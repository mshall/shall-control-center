# V10 R03 / SW-352 — synthetic healthcare portfolio git rehearsal (test-only)

> **Status:** BUILT · **REHEARSAL_EXECUTED (synthetic OS-temp only)** — 20 `node:test` tests, all passing. **NOT app runtime evidence, NOT real data, NOT independent human/agent review, NOT merged, NOT a release or R03 completion claim.**
> **Branch:** `swarm/v10-r03-synthetic-portfolio-git-rehearsal` · **Base:** `ea9b2d9d79fef276260dce350aa1f1e10da9cc11`
> **Worktree:** `.worktrees/worker-352-portfolio-rehearsal`
> **Task:** SW-352/R03 · **Timeline:** tree-5b69afa374319480
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · git 2.54.0 (Apple Git-157)
> **Evidence:** `reports/evidence/v10-r03-synthetic-portfolio-rehearsal-2026-12-23.json`
> **Labels:** SYNTHETIC · REHEARSAL_EXECUTED_IN_OS_TEMP · REAL_GIT · TEST_ONLY · NO_APP_RUNTIME_EVIDENCE · NO_REAL_DATA · NOT_MERGED_BY_WORKER

This is a **synthetic, disposable, test-only git rehearsal**. It materialises the w325 `syntheticHealthcarePortfolio` fixture into real local git repositories under `os.tmpdir()`, runs the rehearsal there with real git and real `node --test` commands, records observed receipts, and deletes the temp tree before the test finishes. No real organization, patient, customer, repository, credential, remote or clinical system is accessed.

## 1. Scope — three NEW files only

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-r03-synthetic-portfolio-rehearsal.test.js` | **NEW** — the rehearsal harness and 20 `node:test` assertions over observed results |
| `docs/implementation/workstreams/v10-r03-synthetic-portfolio-rehearsal.md` | **NEW** — this handoff |
| `reports/evidence/v10-r03-synthetic-portfolio-rehearsal-2026-12-23.json` | **NEW** — observed evidence report (written by the opt-in `SHALL_V10_R03_WRITE_EVIDENCE=1` run) |

**No existing source, test, fixture, package manifest, route, UI, scheduler, persistence, worker or plugin was modified.** The w325 fixture (`packages/shall-product/src/syntheticHealthcarePortfolio.js`) is imported unmodified. `node_modules` was copied from the main checkout only to run the suites; it is gitignored and untracked (the rehearsal itself imports only `node:*` built-ins and the fixture module). No merge, rebase or push was performed.

## 2. What was actually run

The test creates `os.tmpdir()/shall-v10-r03-sw352-<random>` (asserts it is under the real `os.tmpdir()` and outside the repository/worktree) and, via `createSyntheticHealthcarePortfolio()`:

1. **Materialises 12 real git repositories** at the fixture's exact relative paths (`synthetic-rehearsal/repos/<org-slug>/<project-slug>`), one independent `.git` object store per tenant/project, with deterministic generated file content and deterministic commit identity/dates. Each repo gets a `main` baseline commit; the five repos whose fixture `currentBranch` is an agent/wip branch get that branch with a synthetic agent-prep commit. `git status` and `git diff` are asserted against the fixture's five uncommitted dirty edits.
2. **Inspects tenant/file isolation before any snapshot**: 6 project directories per tenant only, 12 distinct git dirs, no remote/url config, no alternates/commondir, no symlinks, no unsafe tracked paths, no other-tenant token in any working file, no other-tenant token in any git rev (history) blob.
3. **Takes a before snapshot** (expected digest from generated expected state, observed digest from actual files/branches) and an all-files-including-`.git` manifest of the whole portfolio tree. No git command touches the preserved portfolio after this point.
4. **Runs all scenario work in scratch clones** under `os.tmpdir()/.../scratch/`, never in the preserved 12 repos:
   - disjoint concurrent branches merge cleanly;
   - two conflicting branch pairs conflict on a real `git merge` and are then aborted;
   - the scoped change plan runs preview → apply → tests → review receipt → `git revert`;
   - the second incompatible consumer gets its own producer branch and actual failing consumer test.
5. **Retakes the snapshot and full-tree manifest after all scenarios**, compares them, and deletes the temp tree.

The w325 fixture supplies IDs, tenant tags, branches, write scopes, change-plan limits and acceptance scenario names. Because the fixture is a pure descriptor with no file bytes, repository content is **generated deterministically** from the fixture's invented metadata (file paths, names, kinds) rather than read from any real project.

## 3. Observed results

| Check | Observed result (from the report) |
|---|---|
| Fixture | `verifySyntheticHealthcarePortfolio(FIXTURE) === true`; digest `1f649dac4f6fbeb7528988c48fabc01b8d3eb293d7fb4f119bd077e12badc3a8`; counts 2 orgs / 4 workspaces / 12 projects / 12 repos / 5 dirty / 4 concurrent agents / 2 conflicts / 2 incompatible consumers / 8 isolation surfaces / 26 scenarios |
| Materialisation | **12 repos**, 2 tenants × 6 projects, **72 tracked working files**, **342 files including `.git`** (Git-installation hook templates excluded); 7 clean + 5 dirty repos; branch names and dirty file sets match the fixture |
| Independence | **12 distinct git dirs**; `git rev-parse --show-toplevel` is each repo itself; no shared common dir; **0 remotes**, **0 remote/url config entries**, 0 alternates/commondir, **0 symlinks**, **0 unsafe tracked paths** |
| Tenant/file leaks | **0** cross-tenant matches across working-tree files; **0** cross-tenant matches in all git history blobs; tokens scanned per tenant include the other tenant's tag, id, slug, name and tenantId |
| Dirty edits | **5 / 5 preserved byte-identically** (`expectedAfterSha256 === observedBeforeSha256 === observedAfterSha256`); each differs from its `expectedBeforeSha256`; dirty diffs are real `git diff` output with recorded numstat + `diffDigest` |
| Snapshot | expected digest = before digest = after digest = `7e358cc7d8468a65f433636a378065b9f0cd303bb987447bb16d036fdacc2513`; **0 unintended writes**; refs unchanged; full portfolio tree incl. `.git` unchanged (342 files; Git-installation hook templates excluded) |
| Disjoint concurrent merge | `repo-nl-admin-ui`; branches `feature/nl-admin-theme-focus` (2 files) and `feature/nl-admin-nav-shortcut` (2 other files); two clean `--no-ff` merges; 4 merged files; merged test run `node --test` **exit 0, 4 tests / 4 pass / 0 fail** |
| Conflicting branch pairs | **2 / 2 detected** by real `git merge` (non-zero exit, `CONFLICT` output, unmerged index stages 1/2/3, both sides present, markers present). `git merge --abort` restored the pre-second-merge content, left the tree clean and the main bytes equal to baseline |
| Incompatible consumers | **2 / 2 detected by an actual failing test**: baseline control on contract v1 → exit 0, 1 pass; candidate contract v2 → exit 1, 1 fail, message `producer contract version must match the pinned consumer contract`; producer shape unit test → exit 0. Consumer compatibility is checked with a real `node --test test/consumer-contract-compat.test.js` in a scratch consumer clone with a real contract file passed by env var |
| Scoped change preview | dry run, **0 writes**, 1 file (`contracts/booking-status.schema.json`), **+14 / −5** lines within plan limits (1 file, 20 added, 8 removed), `diffDigest = 86369bbfb59580b6684a72ce5c36b9af7e88e509d44e29bfec3a57949c6c7043`; preview did not change `git status` or the file hash |
| Scoped change tests | `unit-shared-contracts`: exit 0, 1 pass. `consumer-contract-compat-patient-app`: exit 1, 1 fail (expected until remediation). `tenant-isolation-matrix`: **not exercised for the eight runtime surfaces** (only git/file isolation verified separately). `snapshot-preservation-check`: passed, 0 unintended writes, digest unchanged |
| Review receipt | deterministic harness receipt, `reviewer-nl-independent` distinct from author `agent-nl-contract-v2`; `independentHumanOrAgentReview: false`; verdict **blocked** on consumer failure + unexercised runtime isolation; receipt digest `f959f4c135b60ccbedea613df84ca951bcb41fc922f2d8130ada26161f60596e`; `testEvidenceDigest = 14432d12eef7a192582124dfad2f5c6e834869fc246ecc59b3a19d1ad1ec49ee` |
| Scoped reverse | real `git revert --no-edit` of candidate commit `34fc2665ed70c78c32ab5187bee694c66c69a2ce` → revert commit `a5670e8c714f28c14722be0cef3262cac5e57341`; tree equals `main`; file hash equals before hash; working tree clean; post-reverse snapshot digest equals before digest |
| Broken candidate | candidate commit `34fc2665ed70c78c32ab5187bee694c66c69a2ce`; **actual consumer test exit 1**; pure gate `evaluateSyntheticReleaseCandidate` fed observed outcomes → **rejected**, `released: false`, reasons include `consumer-contract-compat-patient-app`, `tenant-shared-state-check` (not exercised) and `incompatible_consumer:incompatible-consumer-nl-patient-app-booking-status` |
| Cleanup | OS temp root removed, `existsAfterRemoval: false`, 0 same-prefix leftovers; the `before()` finally block removes the tree even on failure; `after()` is a cleanup safety net |

Snapshots are made with hashes of actual file bytes (`sha256`) and actual branch/ref values read from disk after the last portfolio git read. The `expected` digest is built from the generated content plan (before the tree is created) and asserted equal to the observed before/after snapshot digests. The full tree manifest (including `.git/index` etc.) is compared only within the run because its stat data is not cross-run deterministic.

### 3.1 Conflicting branch pairs — observed spans

The fixture declares hunk ranges 12–20 (NL contract) and 40–52 (DF admin nav) as descriptor metadata. The generated bytes produce different actual spans and that is recorded, not hidden:

| Conflict | File | Observed marker span | Marker counts (ours / sep / theirs) |
|---|---|---|---|
| `conflict-nl-booking-status-contract` | `contracts/booking-status.schema.json` | lines 24–36 | 2 / 2 / 2 |
| `conflict-df-admin-navigation` | `src/layout/AdminNav.jsx` | lines 12–24 | 1 / 1 / 1 |

Both pairs are branches of their fixture repository: NL `feature/nl-booking-status-v2` vs `feature/nl-booking-status-compat`; DF `feature/df-admin-nav-compact` vs `feature/df-admin-nav-expanded`. Both sides remain in the conflicted file; `autoResolutionAttempted: false`; the merge is aborted and `main` bytes remain at the baseline.

### 3.2 Fixture descriptor hashes versus actual file hashes

The w325 fixture's `beforeSha256` / `afterSha256` values are SHA-256 of the label strings `synthetic-before:<slug>:<path>` and `synthetic-after:<slug>:<path>` (verified in `observation.fixtureHashSemantics.checks`, 10/10 equal). They are **not** hashes of materialised file bytes, so this rehearsal does **not** claim equality with them. It records them for reference and computes its own `expectedBeforeSha256` / `expectedAfterSha256` / `observedBeforeSha256` / `observedAfterSha256` for all five dirty files. The same applies to fixture `workingTreeDigest`, `baseCommit` and `headCommit` (descriptor values, not git object ids). The snapshot digest above is the rehearsal's own expected-versus-observed file-hash digest.

Portability note: the full-tree snapshot excludes only `.git/hooks/` Git installation templates (for example Git 2.54 ships `sendemail-validate.sample` while Git 2.39 does not). Those static templates are never written by this rehearsal; every other `.git` metadata and state file remains hashed in the before/after digest.

## 4. Acceptance scenario coverage (honest)

`observation.acceptanceScenarioCoverage` maps the fixture's 26 `R03-*` scenarios to what this rehearsal actually observed:

- **Observed (8):** `R03-SNAPSHOT-ZERO-WRITES`, `R03-DIRTY-PRESERVED`, `R03-CONFLICTING-BRANCHES`, `R03-INCOMPATIBLE-CONSUMER`, `R03-CHANGE-PLAN-PREVIEW`, `R03-CHANGE-PLAN-TESTS`, `R03-CHANGE-PLAN-REVERSE`, `R03-BROKEN-RELEASE-REJECTED`.
- **Partial / deterministic receipt only (2):** `R03-CHANGE-PLAN-REVIEW` (harness receipt with a fixture reviewer id, **not** an independent human/agent review), `R03-CONCURRENT-AGENT-SCOPES` (static write-scope disjointness; **not** a parallel agent run or a lease system).
- **Not executed (16):** all 8 `R03-ISO-*` runtime isolation surfaces (search, caches, embeddings, memory, exports, logs, plugins, workers), `R03-OVERLAP-CLAIM-DENIED`, `R03-CLINICAL-OUTPUT-GUARD`, `R03-TENANT-TAGGING-COMPLETE`, `R03-NO-REAL-ACCESS`, `R03-NO-REAL-IDENTIFIERS`, `R03-V9-LINEAGE-PLACEHOLDER`, `R03-V9-3D-QUALITY-PLACEHOLDER`, `R03-V9-AI-EVALUATION-PLACEHOLDER`.

The 8 runtime isolation surfaces stay **unverified**; this rehearsal verified git/file isolation only. The fixture's `tenantTag` metadata is not an executed runtime isolation test.

## 5. Limits

- **Synthetic only** — invented names, records, contracts and repos generated from the w325 fixture in `os.tmpdir()`; no real organization, patient, customer, credential, repository or clinical system was accessed or contacted; no network was used; no remote was configured.
- **No app runtime** — no route, UI, database, search/cache/embedding/memory/export/log/plugin/worker subsystem was exercised. Nothing here proves runtime tenant isolation.
- **Review receipt is not independent review** — the reviewer id is the fixture descriptor and the receipt is computed by the same harness from observed git/test artifacts. It does not replace an independent human or agent reviewer.
- **Sequential, not parallel** — branches were created and merged one after another deterministically; no parallel agents, lease service or overlap-claim denial were executed.
- **Fixtures differ from descriptor digests** — see §3.2. Fixture `beforeSha256` / `afterSha256` / `workingTreeDigest` / `baseCommit` / `headCommit` are descriptor values and do not match generated bytes or real git commits; the rehearsal uses its own expected/observed hashes and commits.
- **Conflict hunk spans differ from the fixture-declared ranges** — real conflicts were detected on the fixture files; the observed marker spans are recorded in §3.1.
- **V9 placeholders only** — lineage / 3D quality / AI evaluation were neither implemented nor measured; the synthetic aesthetics repo only contains a not-run placeholder.
- **R03 is not complete; R04 was not run** — no permission/denial rehearsal, no release qualification, no security sign-off.
- `node_modules` was copied from the main checkout only to run suites; it is gitignored/untracked and is not part of the commit.

## 6. Reproduce

```bash
cd .worktrees/worker-352-portfolio-rehearsal

# Focused (read-only; asserts the committed evidence matches a fresh rehearsal):
node --test --test-reporter=spec apps/local-runtime/test/v10-r03-synthetic-portfolio-rehearsal.test.js

# Re-write the evidence report from an actual run (only this file is written):
SHALL_V10_R03_WRITE_EVIDENCE=1 node --test apps/local-runtime/test/v10-r03-synthetic-portfolio-rehearsal.test.js

# Suites / scan:
npm test
npm run secret-scan
```

The default (no env var) run creates and deletes its own temp tree and does not modify the repository. The temp root is `os.tmpdir()/shall-v10-r03-sw352-*`; the test asserts it was removed and that 0 same-prefix entries remain.

## 7. Verification results

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v10-r03-synthetic-portfolio-rehearsal.test.js` (read-only rerun; asserts committed evidence against a fresh rehearsal) | **20 tests / 20 pass / 0 fail / 0 skipped**, exit 0 (~12.2 s) |
| `SHALL_V10_R03_WRITE_EVIDENCE=1 node --test apps/local-runtime/test/v10-r03-synthetic-portfolio-rehearsal.test.js` | same **20 / 20 pass**, wrote the evidence JSON, exit 0 |
| `npm test` (full workspace suite) | **exit 0** — 3530 tests, 3475 pass, **0 fail**, 55 skipped, 0 cancelled, 0 todo; includes this file's **20 passing tests, 0 skips** |
| `npm run secret-scan` | **passed: 1587 tracked text files, 0 findings** (current tree only; includes the 3 new files) |

Full-suite note: like the w325 run, the full suite rewrote the pre-existing tracked file `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored with `git checkout --`. Final `git status --short` contains **only the three new files** and no tracked modification. Other agents may be running suites in their own worktrees concurrently; this run completed with exit 0. Focused timing ranged 12–16 s with machine load.

### Evidence digest pins (from the report)

- fixture digest `1f649dac4f6fbeb7528988c48fabc01b8d3eb293d7fb4f119bd077e12badc3a8`
- expected = before = after snapshot digest `7e358cc7d8468a65f433636a378065b9f0cd303bb987447bb16d036fdacc2513`
- preview diff digest `86369bbfb59580b6684a72ce5c36b9af7e88e509d44e29bfec3a57949c6c7043` (1 file, +14 / −5)
- scoped candidate commit `34fc2665ed70c78c32ab5187bee694c66c69a2ce`; revert commit `a5670e8c714f28c14722be0cef3262cac5e57341`
- review receipt digest `f959f4c135b60ccbedea613df84ca951bcb41fc922f2d8130ada26161f60596e`; `testEvidenceDigest` `14432d12eef7a192582124dfad2f5c6e834869fc246ecc59b3a19d1ad1ec49ee`
- disjoint-merge commits `a0cdc12ae475ee34514495e32bf8ea06d305269e`, `47d0635611c88a5089ff685fc82cfa89f0defac3`
- DF producer v2 commit `3fb8b60af763ca3bcf627bd6aa531cb63dfb4a50`

## 8. Lead handoff

The three files are additive. Merge the branch commit with the evidence and this doc; no existing contract or source changed. Rerun the focused test after merging to confirm the committed evidence still matches a fresh observation. Do **not** treat the report's `verdict` as app-runtime, real-data, independent-review or release evidence: the evidence boundary is synthetic OS-temp git/file rehearsal only.
