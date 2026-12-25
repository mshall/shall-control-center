# W798 — L4 clean-container merge-train failures: case-sensitive test fixture paths

**Status:** FIXTURE_TESTED (test-only fix; no product code changed).
**Tree:** `tree-5b69afa374319480` · **Worker:** `w798-merge-train-fix` ·
**Branch:** `swarm/fix-merge-train-l4-failures` · **Base HEAD:** `7632f1dd007fc3bf539d18186f7960f78cc8cde2`.
**Date:** 2026-12-26 · **Mode:** local only (temp git repositories, case-sensitive APFS volume,
`--network none` Docker probe). No push / PR / fetch / credentials / spend.

## Root cause

The two L4 failures were **not** a Local Merge Train or w781 integrator defect. They were
test-fixture path-case mismatches hidden by macOS's default case-insensitive APFS and exposed
by the Linux (overlayfs) L4 container.

- `addCandidateCommit(repo, 'A')` with no `files` map writes `${id}.txt`: `A.txt`, `B.txt`,
  `C.txt` (uppercase id).
- The dependency test read `a.txt`, `b.txt`, `c.txt`; the CI-failure test read `a.txt` and
  `c.txt`. On macOS APFS those lowercase reads resolve to the uppercase files silently; on the
  L4 container they are different files and `readFileSync` throws `ENOENT`.
- Other tests that use the default helper files already read `A.txt` (uppercase), and tests
  that want lowercase names pass an explicit `files` map.

At the point of failure the train had already merged correctly: target ref = merged tip,
candidate commits present in the target tree with the exact-case paths the helper wrote, the
checked-out `main` worktree fast-forwarded to that tree, and `git status --porcelain` empty.
The w781 integrator (`apps/local-runtime/src/localCIMergeGateIntegrator.js`) fast-forwards a
clean checked-out target worktree with `git merge --ff-only` and refuses a dirty one with
`target_worktree_dirty`; the `update-ref` fallback is only for a target that is not checked out
in any worktree. No code change was needed there or in `localMergeTrainGit.js` /
`localMergeTrain.js`.

## Reproduction (unchanged base 7632f1dd)

- Normal macOS `TMPDIR` (case-insensitive APFS): real-git file 21/21 pass.
- Case-sensitive APFS sparse image mounted at `/Volumes/W798CS`, `TMPDIR=/Volumes/W798CS/tmp`:

  ```
  TMPDIR=/Volumes/W798CS/tmp node --test --test-concurrency=2 \
    apps/local-runtime/test/local-merge-train-real-git.test.js
  ```

  pre-fix: **19 pass / 2 fail**, identical to L4:

  - `dependency order is honoured ...` — `ENOENT ... /shall-merge-train-deps-*/a.txt` at the
    lowercase `a.txt` read;
  - `CI failure on one candidate isolates it ...` — `ENOENT ... /shall-merge-train-ci-fail-*/a.txt`
    at the lowercase `a.txt` read.
- Linux probe (no network): `docker run --rm --network none node:26-bookworm-slim` creates
  `/tmp/x/A.txt`; `cat /tmp/x/a.txt` → `No such file or directory` (overlayfs, case-sensitive).

Docker note: the L4 image built at 7632f1dd was removed by the pipeline's cleanup step and is
not in the local image store. An offline rebuild from BuildKit cache with `--network none`
missed the `COPY` layer because the build context differs, so the container's `apt-get` step
failed with no network. No full L4 / Docker test run was performed after the fix.

## Fix (test file only, `apps/local-runtime/test/local-merge-train-real-git.test.js`)

- Added `candidateFile(id)` (`${id}.txt`) and used it for the helper's default `files` entry
  and for the candidate-file assertions. The two wrong-case reads now use
  `candidateFile('A' | 'B' | 'C')`.
- Added exact-case `git ls-tree --name-only main` assertions for the dependency and
  CI-failure merged trees, so a case mismatch is caught even on a case-insensitive filesystem.
- Added `git rev-parse main === result.tipShaAfter` checks and extended `assertWorktreesClean`
  to assert `git rev-parse HEAD === git rev-parse main` (no ref/worktree drift after merges).

No changes to `localMergeTrain.js`, `localMergeTrainGit.js`, any integrator, app.js, pins/R01.

## Verification

Case-sensitive APFS `TMPDIR` is the faithful local analogue of the L4 Linux filesystem.

| Run | Result |
|---|---|
| real-git file, case-sensitive TMPDIR, pre-fix | 19 pass / 2 fail (reproduced L4) |
| real-git file, case-sensitive TMPDIR, post-fix | 21 / 21 pass |
| focused 4 files (`local-merge-train-real-git`, `local-ci-merge-gate-real-git`, `localMergeTrain`, `localCIEvidenceGate`), `--test-concurrency=2`, normal TMPDIR ×3 | 67 / 67 pass each |
| same focused 4 files, case-sensitive TMPDIR ×3 | 67 / 67 pass each |

Per-file counts: 21 real-git + 9 w781 real-git + 20 pure planner + 17 w781 gate = 67.
`git diff --check` clean; `node scripts/secret-scan.mjs` clean.

## Residual

- Docker single-file L4 rerun not possible locally without rebuilding the image (needs
  network, which this task forbids); Linux parity is evidenced by the reproduced case-sensitive
  filesystem failures and the overlayfs probe.
- No behavioral change to the merge-train or integrator paths; all existing worktree
  consistency assertions continue to pass.
