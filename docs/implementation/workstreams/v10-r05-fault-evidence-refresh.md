# V10 R05 / SW-426 — fault evidence fingerprint refresh on current main

> **Status:** REFRESHED / FIXTURE_TESTED — **8/8 evidence tests pass; facts and digests unchanged; strict report verdict still `fail`; R05 remains BLOCKED.**
> **Task:** `SW-426/R05` · **Branch:** `swarm/v10-r05-fault-evidence-refresh` · **Base:** `8425a32695170b8e9edfd6f296f8b5d559b52a8d` (current `main` at dispatch)
> **Worktree:** `.worktrees/worker-426-fault-refresh` · **Timeline:** tree `tree-5b69afa374319480`, task `SW-426/R05`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64

> **Evidence label:** REFRESHED / FIXTURE_TESTED for the SW-417 synthetic
> watchdog evidence. This is an evidence-maintenance refresh only: no source
> file was edited, no fact/digest was changed, and this is **not** live
> qualification, **not** an R05 pass and **not** self-certification.

## 1. Scope — four evidence/doc files only, zero source edits

| File | Change |
|---|---|
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` | Re-bound the stale `apps/local-runtime/src/app.js` fingerprint to actual current-main bytes/SHA-256; recomputed the test file's own fingerprint after the provenance edit; added a `fingerprintRefresh` block. Fixture facts, mappings, plan/report digests, counts and verdicts are unchanged. |
| `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` | Header note plus assertions over `fingerprintRefresh`; still the same **8** tests. No fixture, mapping, invariant or report-generation logic changed. |
| `docs/implementation/workstreams/v10-r05-additional-fault-evidence.md` | Top note pointing at this refresh; original SW-417 text kept as the historical snapshot. |
| `docs/implementation/workstreams/v10-r05-fault-evidence-refresh.md` | **NEW** — this handoff. |

No edit to `app.js`, `runWatchdog.js`, `faultLab.js`, `failover.js`,
`v7Runtime.js`, routes, UI, schema, migrations, manifests, existing tests or
other evidence. No merge, rebase or push. `node_modules` is git-ignored and
untracked.

## 2. Cause — one stale `app.js` fingerprint, not a behavior failure

SW-417 generated its evidence on base `de70128a67d34a26437cd045b81559b54f1fde15`.
At that base `apps/local-runtime/src/app.js` was **994446 bytes**,
SHA-256 `7fe57c4cd8ada60ddb24b4094dbf39c7dadffa3f0333e6f0e6aed86ed91e202a`.

Before SW-417 merged, main also merged the SW-409 readiness-history fix
(`6473a5e4`, merge `481b2509`), which changed `app.js` by **+16/−1 lines** to
**995342 bytes**, SHA-256
`4d3b7e8339e54cd424639c48a6b151c73d9ee9a280d181273576022898e1efca`.
SW-417 then merged at `64c42062` with evidence still pinning the older
`app.js` bytes. No later main merge up to `8425a326` changed `app.js` again.

On base `8425a326`, before this refresh, the scoped test was **7 pass / 1 fail**:

```
AssertionError [ERR_ASSERTION]: fingerprint bytes mismatch for apps/local-runtime/src/app.js
  994446 !== 995342
```

All other eight recorded fingerprints already matched the files on this base.
No fixture fact, invariant result, plan digest or report digest changed.

## 3. Refresh — actual current bytes, deterministic and honest

The w417 test has no evidence-rewrite environment switch, so this refresh is a
**minimal re-pin to the actual bytes and SHA-256 on current main**; no generator
or source path was added. The test recomputes every listed fingerprint, so the
new values are validated against the live files, not trusted from this document.

| Fingerprinted file | Before (w417 record) | After (this branch) |
|---|---|---|
| `apps/local-runtime/src/app.js` | 994446 / `7fe57c4c…091e202a` | **995342 / `4d3b7e83…9898e1efca`** |
| `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` | 54263 / `0da44912…413a1eea` | **56209 / `a4ce8a44…322b55d2d`** (cause: this refresh's provenance assertions) |

The other **7** fingerprints are unchanged (faultLab.js, runWatchdog.js,
failover.js, v7Runtime.js, w400 evidence/test/doc). `app.js` stays in the list
instead of being dropped: it is the module whose `createApp()` the temp-runtime
smoke executes, so the pin is meaningful. A fingerprint is a snapshot of the
validated base, not a claim that the file cannot change later; any later change
makes the test fail until the evidence is refreshed again.

The evidence JSON now carries a `fingerprintRefresh` block (task, worker,
branch, base, time, cause, before/after, unchanged count) and the test asserts
its key invariants (SW-426 task, base, changed paths, after values equal the
recorded fingerprints, watchdog boundary).

### 3.1 Facts and digests still valid

Re-run on this branch after the refresh:

| Check | Result |
|---|---|
| Fixture facts re-derived and compared with evidence JSON | unchanged; every positive fact passes and every negative control fails the same invariant |
| Plan digest | `sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac` — unchanged |
| Report digest | `sha256:1b4047b25e046246bf1be3b2e6670e62686d619a4b8f3de0470eca00d1dec231` — unchanged, two evaluations byte-identical |
| Report counts | 9 scenarios: 2 pass, 0 fail, 7 blocked; 31 criteria: 9 pass, 0 failed, 22 missing; 9 observations, 9 detected negative controls; 44 blockers (22 evidence-missing + 22 negative-control-missing) |
| Strict verdict / R05 | **`fail` / blocked** — unchanged; not an R05 pass or qualification |

## 4. Boundary with w425 and future watchdog changes

- `w425` was **not merged** at base `8425a326`. This refresh includes **no
  future w425 watchdog change**.
- `packages/shall-execute/src/runWatchdog.js` remains at **41240 bytes**,
  SHA-256 `75bfcbb53355de44327e905b1bf2ebd78e4131bf53ac818ead43c6f19e83493c`,
  matching the w417 record.
- If w425 later merges and changes the watchdog (or any other fingerprinted
  file), that is a new change: refresh the affected fingerprints and re-check
  the mapped facts and report digest at that time. This document does not
  pre-adopt or predict it.

## 5. Verification

```bash
# scoped evidence suite — 8 tests, 8 pass, 0 fail, 0 skipped
node --test --test-reporter=spec \
  apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js

# full workspace suite on this worktree
TMPDIR=$(mktemp -d /tmp/shall-w426-suite.XXXXXX) npm test

# tracked + untracked (excluding git-ignored) secret scan
npm run secret-scan
```

| Check | Result |
|---|---|
| Scoped evidence test | **tests 8 · pass 8 · fail 0 · cancelled 0 · skipped 0 · exit 0** (before refresh: 7 pass / 1 fail) |
| Full workspace suite | **26 workspace blocks · tests 4168 · pass 4098 · fail 3 · cancelled 0 · skipped 67 · todo 0 · exit 1** — **not green** on base `8425a326`; all 8 SW-417 tests passed inside the suite. See §5.1. |
| Isolated rerun of the 3 failing files | **tests 27 · pass 25 · fail 2 · skipped 0 · exit 1** — the two pre-existing failures remain; the `v64-owner-migration` loopback ECONNRESET passes when load is removed |
| Secret scan | **passed — 1801 tracked text files, 0 findings** (current tree only) |
| Working tree scope | only the 4 scoped files after restoring the suite side-effect; no source file changed |

### 5.1 Full-suite failures — all outside this refresh

| Failing test | Observed | Classification |
|---|---|---|
| `v10-r01-real-source-manifest.test.js:435` | actual `swarm/v10-r01-real-source-manifest` !== current branch `swarm/v10-r05-fault-evidence-refresh` | **Pre-existing, branch-name-bound.** The committed w404 manifest records its own branch; the w417 doc recorded the same failure on its branch. This test failed in isolation too. No manifest or evidence was edited to force a pass. |
| `v7-p007-readiness-fixes-independent.test.js:1140` | `checkNumber resets: history is per app instance` — **5 !== 1** | **Pre-existing stale assertion on base `8425a326`.** SW-409's persisted readiness history is already in main and makes `checkNumber` continue across restart. The sibling `v7-p007-readiness-independent.test.js` was updated by w409, but this `-fixes-independent` SW-410 F4 probe was not. It reproduces in isolation; SW-426 touched none of these files. Out of scope — needs the readiness owner to reconcile. |
| `v64-owner-migration.test.js:492` | `TypeError: fetch failed` / `read ECONNRESET` | **Load-sensitive loopback IdP flake.** It passed in the isolated rerun (and is unrelated to this evidence-only change). |

Full-suite side effect (reverted, not committed):
`reports/evidence/v64-app-bundle-updater-2026-12-22.json` was rewritten by an
existing test; restored with `git checkout --` before the secret scan. The
refreshed SW-417 evidence test itself passed all 8 cases inside the full suite.

## 6. Limits

- Evidence-maintenance only: no product behavior, gate, mapping, fact or digest
  changed. The evidence label remains INDEPENDENT_REFERENCE_VALIDATED /
  FIXTURE_TESTED for synthetic watchdog-derived observations.
- Pins bind evidence to the exact validated base only. Any later change to a
  fingerprinted module, test, evidence file or doc requires a fresh refresh;
  this refresh does not make the evidence immutable.
- w425's future watchdog change is not included or assumed. Watchdog semantics
  after w425 were not tested here.
- Not a new independent review, not a live qualification, not an R05 pass and
  not a GO. All w417 limits and open gaps remain: 22/31 criteria missing, 7/9
  scenarios blocked, strict report verdict `fail`.
- One host (macOS arm64), Node v24.15.0.

### Next safe step (outside this scope)

- Integrator: review the scoped diff, then merge only after the branch-bound
  full-suite failure classification in §5 is checked. Do not label this as an
  R05 pass.
