# DEVICE-B-CONTEXT-COMPRESSION-PLANNER — w806 Device B evidence

**Task:** DEVICE-B-CONTEXT-COMPRESSION-PLANNER · **timeline tree:** `tree-5b69afa374319480`
**Worker:** w806-device-b-context-planner · **Local coordination branch:** `swarm/device-b-context-compression-planner`
**Delegated by:** lead · **Local coordination HEAD:** `bb5af912798225b39a50c0f2a54aebc153eff105`

> **Result:** a real new pure module and its test suite were authored via SSH, then
> syntax-checked, tested and committed **on Device B** (`vanthor-intel-worker`).
> The returned commit bundle plus every evidence file is in this directory.
> **Nothing was integrated locally and no local product file was edited.**
> The local coordination change is this evidence directory only.

## Result at a glance

| Item | Value |
|---|---|
| Device B commit | `64764fbf985be414ace8bca89c9eb3f53888295a` |
| Device B tree | `e7369f0a8b021305474ffcec9d256e7a2fb1bc24` |
| Parent / task base | `bb5af912798225b39a50c0f2a54aebc153eff105` |
| Base tree | `f78f8b9f094f1613319fa7a1cc090da82b21fcb5` |
| Device B branch | `swarm/device-b-context-compression-planner` |
| Device B worktree | `/Users/shall/vanthor/work/device-b-context-planner` |
| Commit message | `feat(context): deterministic dedupe and version-bound compression planner` |
| Diffstat | 2 files changed, 3343 insertions(+) — both new files, no existing file touched |
| New source | `packages/shall-product/src/contextCompressionPlanner.js` — 2208 lines, 98302 bytes, sha256 `04100c83…72cfd1` |
| New test | `packages/shall-product/test/contextCompressionPlanner.test.js` — 1135 lines, 58669 bytes, sha256 `ec45106a…6f855` |
| Tests (Device B) | **52 tests · 52 pass · 0 fail · duration_ms 180.027614** · exit 0 (post-commit run) |
| Syntax check (Device B) | `/usr/local/bin/node --check` on both files: exit 0 |
| Static purity scan (Device B) | forbidden code hits NONE; `sideEffects: false` present |
| Bundle | `device-b-context-planner.bundle` — 35238 bytes, sha256 `308c7b03…33ef0d` |
| Bundle ref | `refs/heads/swarm/device-b-context-compression-planner` → `64764fbf…` |
| Bundle requires | `bb5af912…` (present locally; `git bundle verify` says okay) |
| Device B worktree after commit | clean (`git status --porcelain` empty) |
| Local product files edited | **NONE** (local commit is evidence only) |
| Evidence labels | `BUILT_ON_DEVICE_B` · `TESTED_ON_DEVICE_B` · `NOT_INTEGRATED` · `AUTHORED_VIA_SSH` |

## What the module does

`planContextCompression({ now, segments, summaries, policy, task })` is a
**pure, zero-import, deterministic, unwired** context compression planner. It
returns a deeply frozen report with `sideEffects: false` and an injected `now`
(no clock/randomness/timers/network/filesystem inside the module).

The plan is built in this order:

1. **Scope isolation** — every segment gets an isolation key from
   `scope` (project | workspace) plus projectId/workspaceId. Dedupe buckets
   include isolation key, kind and trust. No duplicate is excluded and no
   summary coverage is accepted across two projects/scopes; a multi-scope or
   mismatched-project summary is listed in `staleSummaries` and never used.
   `task.projectId` / `task.workspaceId` / `task.scope` filter the plan;
   excluded segments are listed in `outOfScopeSegments` and never counted.
2. **Protection** — protected kinds (`instruction`, `constraint`, `security`,
   `contract`, `api`, `decision`, `ownership`, `acceptance`), unresolved
   blockers, `exact: true`, `critical: true`, critical flags, and (by default)
   unknown kinds are **always selected verbatim**. A summary that covers any
   protected segment is ineligible (`covers_protected_segment`). If the
   protected set alone exceeds the budget, its token estimate is unknown, or
   it breaks `retention.maxSelectedItems`, the plan is **`status: 'refused'`**
   with a coded refusal in `refusals` / `unresolvedBudget`; protected text is
   never shortened or dropped.
3. **Dedupe** — exact duplicates use the SHA-256 of NFC/whitespace-normalized
   text (or a caller-provided content hash for textless segments); near
   duplicates use deterministic token-set Jaccard / token-bigram Dice at or
   above `policy.dedupe.nearThreshold` (default 0.8) with minimum token/char
   gates. Only non-protected segments can be dropped. `excludedDuplicates`
   retains both `sourceRef` and `duplicateSourceRef`, `duplicateOf`, match type,
   similarity, and `tokensSavedEstimate`.
4. **Version-bound summaries** — a summary is usable only when its
   `version` / `commitSha` binding matches every covered segment's current
   binding AND every covered segment's current normalized hash matches the
   summary's covered hash. Default `policy.summaries.requireCoveredHashes` is
   `true`; setting it to false permits version-only validation, but the
   selection is flagged `hashVerified: false` and requires review. Stale
   bindings are listed in `staleSummaries` with explicit reason codes; valid
   summaries only replace non-protected, non-duplicate segments and must still
   save `policy.compression.minSavingsRatio`.
5. **Budget and ordering** — protected segments first, then valid summaries
   ordered by savings, then the remaining non-protected segments by relevance
   score, recency, id. Everything that does not fit is deferred with an
   explicit reason (`budget_exceeded`, `unknown_token_estimate`,
   `retention_item_limit`, …). `unresolvedBudget` reports token overflow,
   deferred tokens/ids, unknown estimates and reason codes.
   `estimatedTokensBefore` = all in-scope segments; `estimatedTokensAfter` =
   selected verbatim segments + selected summaries;
   `compressionRatio = after / before` (null when before is 0).
6. **Local model candidates** — `summaryCandidates` are proposals only, and
   only when `policy.model.allowed` **and** `policy.model.qualified` are true
   (and lossy summaries are permitted). `model.attempted` / `invoked` /
   `executed` are always false and `model.invocation` is always null. No
   model, local runtime or cloud service is called. `policy.model` is a
   boolean or `{ allowed, qualified, modelId }`.
7. **Estimates, not provider counts** — a caller `tokenEstimate` is used as-is
   and every plan number is labelled `estimated`; where it is missing the
   deterministic heuristic `ceil(unicodeCodePoints(text) / 4)` is used and
   flagged `text_heuristic`; where both are missing the estimate is `null`,
   listed in `unknownEstimateSegmentIds`, and the segment is deferred or the
   plan refused. `accounting.actualProviderTokens` is null and
   `providerTokenizationUsed` is false.
8. **Secrets** — the planner does **not** redact; text flows through untouched.
   Every plan includes a `secrets_not_redacted` warning telling callers to use
   the existing redaction path (`contextManager.redactSensitive`) and never to
   compress secrets or credentials.

The report includes `selectedSegments`, `selectedSummaries`, `planItems`,
`excludedDuplicates`, `staleSummaries`, `ineligibleSummaries`,
`deferredSummaries`, `protectedSegments`, `deferredSegments`,
`outOfScopeSegments`, `summaryCandidates`, `unresolvedBudget`,
`estimatedTokensBefore`, `estimatedTokensAfter`, `estimatedSavingsTokens`,
`estimatedSavingsRatio`, `compressionRatio`, `citations`, `sourceMap`,
`recoveryMap`, `requiresReview`, `reviewReasons`, `refusals`, `warnings`,
`model`, `counts`, `accounting`, `budget`, `task`, `policy` and `sideEffects`.
`recoveryMap` carries the exact original text for every verbatim selected
segment and every summary-covered original, keyed to the same plan item id;
`sourceMap` records original hashes and source refs for recovery.

Key policy defaults (`CONTEXT_COMPRESSION_POLICY`): budget `maxTokens: 8000`,
`reserveTokens: 0`; dedupe near threshold 0.8; `minSavingsRatio: 0.1`;
`modelTargetRatio: 0.35`; `minSummarySourceTokens: 24`;
`model.allowed: false`; `model.qualified: false`; `requireCoveredHashes: true`;
`requireProvenance: true`; retention age/item caps null. Unknown policy keys are
rejected. Convenience aliases exist for `budget` (number),
`maxTokens` / `budgetTokens`, boolean `dedupe`, boolean `model`; aliases are
resolved and validated by `resolveContextCompressionPolicy`.

Exports: `planContextCompression` (default + named), `resolveContextCompressionPolicy`,
`CONTEXT_COMPRESSION_POLICY` / `CONTEXT_COMPRESSION_DEFAULT_POLICY`,
`CONTEXT_COMPRESSION_PLAN_SCHEMA`, `ContextCompressionPlannerError`,
`normalizeContextText`, `sha256Hex`, `contextTextHash`, `contextSimilarity`.

## Exact verification (run on Device B, not locally)

```text
cd ~/vanthor/work/device-b-context-planner
/usr/local/bin/node --check packages/shall-product/src/contextCompressionPlanner.js
/usr/local/bin/node --check packages/shall-product/test/contextCompressionPlanner.test.js
/usr/local/bin/node --test packages/shall-product/test/contextCompressionPlanner.test.js
```

Observed (captured in `test-stdout.txt`, post-commit run):

```text
ℹ tests 52
ℹ suites 0
ℹ pass 52
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 180.027614
NODE_TEST_EXIT=0
```

- `node --version` on Device B: `v24.15.0`; `git version 2.50.1 (Apple Git-155)`.
- Host `Mohameds-MBP`, `Darwin … x86_64`; author/committer `vanthor-intel-worker <vanthor-intel-worker@local>`;
  commit date `2026-12-26T01:54:10+04:00`.
- Node's `node --check` output is in `node-check.txt`; source purity output in
  `purity-check.txt` (22 forbidden-pattern checks over code-only lines →
  `forbidden_code_hits=NONE`, `purity_ok=true`, `sideEffects_false_literal=present`).
- Tests cover: exact & whitespace-normalized duplicates, cross-project /
  cross-workspace / cross-scope / trust / kind isolation, near-duplicate
  threshold and below-threshold behaviour, protected-kind/flag/blocker
  preservation, protected summary rejection, protected budget & unknown
  estimate refusal, stale version/hash/binding/summary coverage cases,
  version-only summaries with review flag, measured-summary selection + exact
  recovery map, expiry, provenance/savings gates, task scope filter, budget
  overflow/exact fit/reserve, unknown & text-heuristic estimates, local-model
  gating with zero execution, relevance ordering, protected-first ordering,
  retention caps, input-order independence (byte-identical JSON), frozen-input
  immutability, deep-frozen output, no Date instances, coded invalid-input
  errors, policy merge/freezing, and a static purity scan.

## Bundle verification (local coordination worktree, read-only)

```text
git bundle verify reports/evidence/device-b-dev-r232-context-planner/device-b-context-planner.bundle
  -> contains 64764fbf…; requires bb5af912… (present locally); okay.

git fetch ./reports/evidence/device-b-dev-r232-context-planner/device-b-context-planner.bundle \
  refs/heads/swarm/device-b-context-compression-planner:refs/w806-verify/device-b-context-compression-planner
  -> verification ref 64764fbf985be414ace8bca89c9eb3f53888295a
  -> tree e7369f0a8b021305474ffcec9d256e7a2fb1bc24
  -> parent bb5af912798225b39a50c0f2a54aebc153eff105
  -> diff --numstat: 2208 src lines, 1135 test lines, both new (A)
  -> sha256 of committed blobs via git show matches Device B hashes
     (04100c83…72cfd1 and ec45106a…6f855)
```

The full output is in `local-verify.txt`. No local branch was merged or
checked out; the verification ref is
`refs/w806-verify/device-b-context-compression-planner` and carries no
working-tree changes. Local coordination HEAD stays `bb5af912…` until the lead
commits this evidence directory. Nothing was pushed, no PR was created, and no
`origin` fetch / `gh` was used.

## Device B coordination trail (no destructive or remote-network operations)

- Local coordination worktree verified: `.worktrees/worker-806-device-b-context-planner`,
  branch `swarm/device-b-context-compression-planner`, HEAD `bb5af912…`, clean base.
- Local bundle built from HEAD + `refs/heads/local-first/2026-12-24-steer`
  (`/tmp/vanthor-r232-bb5af912.bundle`, 214104488 bytes, sha256
  `f69aa8cd…c8f4f60`), copied over SSH to `~/vanthor/repos/vanthor-r232.bundle`
  (same sha256), fetched into the existing bare repo
  `~/vanthor/repos/vanthor.git` as
  `refs/remotes/origin/local-first/2026-12-24-steer` → `bb5af912…`.
- New independent worktree created at `~/vanthor/work/device-b-context-planner`
  on new branch `swarm/device-b-context-compression-planner` at base `bb5af912…`.
  Existing Device B worktrees were untouched and remained clean
  (`device-b-ci-placement` `714a5952…`, `device-b-c1-clock` `53fc1c32…`).
- Bundle back: `~/vanthor/repos/w806-device-b-context-planner-r232.bundle`
  → `device-b-context-planner.bundle` (same sha256 `308c7b03…33ef0d`), thin
  bundle with base `bb5af912…` as prerequisite.
- No `sudo`, no router/Kiorly access, no downloads/installs, no push/PR/merge,
  no `gh`, no `origin` fetch locally; remote writes were only under
  `~/vanthor/`. No existing Device B worktree, branch or ref was deleted or
  rewritten.

## Limitations / honest scope

- **Pure library module only**: unwired. `packages/shall-product/src/index.js`
  and every other existing file are untouched; the lead must decide on
  integration. No runtime route/queue imports it.
- **SSH-coordinated authoring; Node checks/tests executed on Device B.**
  Local work was limited to authoring/iterating on temp files, transferring
  them, and evidence coordination. The evidence run is the Device B run.
- Tests are synthetic fixtures with an injected `now`; no real provider
  tokenizer was called and no provider token count is claimed. All token
  numbers are estimates (`tokenEstimate`, or the flagged character heuristic,
  or a caller-supplied summary `tokenCount` whose own provenance is preserved
  as measured/estimated/unknown).
- Near-duplicate detection is deterministic token similarity, not semantic
  equivalence. It only runs inside a same scope/project/kind/trust bucket,
  never drops protected segments, and any near-duplicate exclusion sets
  `requiresReview`.
- Summaries are assumed to be text the caller already trusts/provenanced;
  provenance `measured` is recorded but the plan-level accounting stays
  `estimated`. Model proposal gating is policy-only: this module never calls
  a model, so "qualified" is whatever the caller states in policy.
- **No redaction** is claimed or performed; callers must run the existing
  redaction path and must not compress secrets.
- `retention.maxSelectedItems` counts plan items (a selected summary is one
  item). `retention.maxSummaryAgeMs` excludes old summaries as stale. No
  segment age expiry is implemented.
- No package-wide test suite was run; only the new test file and `node --check`
  on both new files. Two new files only → no existing tests/runtime changed.
- No `sudo`, no network downloads, no push/PR/merge, no `gh`; remote writes
  only under `~/vanthor/`.

## Evidence files

| File | Purpose |
|---|---|
| `device-b-context-planner.bundle` | Thin git bundle of the Device B commit (requires `bb5af912…`) |
| `device-b-context-planner.diff` | Full diff of the two new files against `bb5af912…` |
| `device-b-commit.txt` | Commit sha/tree/parent/author/date, numstat, status, env, file hashes |
| `test-stdout.txt` | Full post-commit Device B `node --test` output (52 ✓, exit 0) |
| `node-check.txt` | Device B `node --check` output for both files |
| `purity-check.txt` | Device B static purity scan result for the source |
| `local-verify.txt` | Local bundle verify/fetch/tree/diff/hash verification log |
| `evidence.json` | Machine-readable evidence record (`w806.device-b-context-planner.evidence.v1`) |
| `manifest.json` | sha256 + bytes inventory of every file here except itself |
| `README.md` | This report |
