# DEVICE-B-CI-CACHE-POLICY — w814 evidence (r234, gate-fix round)

**Status:** device B built, gate-fixed, tested, **secret-scan clean** — awaiting Lead/w815 gate. Not integrated.
**Tree:** `tree-5b69afa374319480` · **Worker:** `w814-device-b-cache-policy`
**Device B candidate commit:** `b294191a4555944f57e6d35d3b4af67ae066b571`
**Tree:** `023d434538984d0fcecf00c1648586c6d509f1d0` · **Parent:** `788633a252c7267647997dde94e6c408f84180e1`
**Branch (Device B):** `swarm/device-b-ci-cache-policy` at `/Users/shall/vanthor/work/device-b-ci-cache-policy`

Evidence labels: `BUILT_ON_DEVICE_B`, `TESTED_ON_DEVICE_B`, `SECRET_SCAN_CLEAN_ON_DEVICE_B`, `NOT_INTEGRATED`, `AUTHORED_VIA_SSH`.

---

## 1. Result in one screen

| Item | Value |
|---|---|
| New source | `packages/shall-product/src/ciCachePolicy.js` — 1,319 lines, 49,157 bytes, sha256 `bbde58e7…37a91` (untouched by gate fix) |
| New tests | `packages/shall-product/test/ciCachePolicy.test.js` — 1,175 lines, 53,471 bytes, sha256 `25358ce0…2a87` (gate-fix version) |
| Commit | `b294191a…571` — `test(ci): use allowlisted synthetic private-key fixture` — 1 file changed, 1 insertion(+), 1 deletion(−) |
| First commit (kept as parent) | `788633a252c7267647997dde94e6c408f84180e1` — `feat(ci): deterministic content-addressed cache and dedupe policy` |
| Cumulative diffstat vs base `45f42ad8` | 2 files changed, 2,494 insertions(+), 0 deletions — new files only |
| Tests on Device B | **106 tests, 106 pass, 0 fail** — `/usr/local/bin/node --test packages/shall-product/test/ciCachePolicy.test.js` |
| Test duration | 180.7 ms (exact command, post-commit); 183.0 ms (spec reporter); 175.3 ms pre-commit after fix |
| Secret scan on B | `/usr/local/bin/node scripts/secret-scan.mjs` → **0 findings**, 3,081 tracked text files, exit 0 |
| Syntax | `node --check` OK for source and test (Node v24.15.0) |
| Bundle | `device-b-ci-cache-policy.bundle` — 25,026 bytes, sha256 `32ba746f…e98c`, contains BOTH commits, verified in temp clone |
| Diff | `ci-cache-policy.diff` — 105,608 bytes, sha256 `4b3cbaa8…ec2c`, cumulative `45f42ad8..b294191a` |
| Local coordination | evidence directory only; first evidence commit `8f91e506…` then a gate-fix evidence commit (this state) |
| Integration | none — no push, no PR, no merge, no fetch origin, no `gh` |

## 2. Gate fix (Lead secret-scan)

Lead's secret scan blocked first candidate `788633a2…`:

```
packages/shall-product/test/ciCachePolicy.test.js:723: possible private-key
```

The synthetic fixture literal on that line used a **RSA** private-key header, which the scanner
does not allowlist. The fix is **one line in the test file only** (`gate-fix.txt`):

- Replaced the fixture literal with the **scanner-allowlisted synthetic OPENSSH private-key
  fixture** — the same synthetic pattern used by
  `packages/shall-product/test/remoteWorkerState.test.js` (a literal backslash-n suffix).
- **Assertion preserved:** the test still expects `status: 'rejected'`,
  `reason: 'secret_material'` and the job to remain unkeyed.
- **No scanner rule or allowlist was changed.** `scripts/secret-scan.mjs` is untouched.
- **No module detection weakened.** `ciCachePolicy.js` is byte-identical to the first candidate
  (sha256 `bbde58e7…37a91`); its private-key detection regex still matches the new fixture.
- Follow-up commit on the same branch: `b294191a4555944f57e6d35d3b4af67ae066b571`
  (parent `788633a2…`, tree `023d4345…`).
- After the fix on Device B: 106/106 tests pass and `node scripts/secret-scan.mjs` reports
  **0 findings across 3,081 tracked text files**.

## 3. What the module does

`planCICache({ now, jobs, entries, policy })` → deeply frozen, deterministic report.
Pure: **zero imports** (self-contained SHA-256), injected `now` only, no clock/random/timers/fs/net,
`sideEffects: false`, `speedupClaimed: false`. It plans; it never stores, deletes, cancels or runs.

### 3.1 Content-addressed key (all build inputs → `ci1:<sha256>`)

The key is `sha256` over a canonical JSON document (`shall.ci-cache-key.v1`) containing
**all** relevant build inputs:

`repoId`, `scopeId` (null when absent), `commitSha`, `treeHash`, `sourceHashes`,
`dependencyLockfileHashes`, `toolchainVersions`, `runtimeVersions`, `os`, `arch`
(binary classes only), `buildFlags`, `configHashes`, `suiteId`, `artifactClass`.

Deliberately **not** in the address: `outputHash` (verification digest), `sizeBytes`,
`createdAt`, `ttlMs`, `inFlight`, `hashVerified` for binary classes — these are lifecycle /
verification data, not build inputs. Changing any real input field changes the key; hash spellings
(`sha256:` prefix, uppercase) and map insertion order are canonicalised. Hash maps accept a
`{name: hash}` object or an array of hex strings (array form is sorted; it is a distinct key
document from the named-map form).

**Fail closed:** if any required build input is missing or malformed, `cacheKey` is `null` and
the decision is a miss (`incomplete_key_inputs` / `invalid_key_inputs`) with `missingFields` /
`invalidFields`. No key is fabricated from partial inputs. Unknown artifact classes are rejected.

### 3.2 Architecture isolation

- Binary classes (`package-download`, `build-intermediate`, `test-result`, `static-analysis`):
  `arch` is in the key, and a hit additionally requires the entry's declared arch to equal the
  job's arch. `arm64` / `x86_64` artifacts are never shared. A same-key entry claiming the other
  arch is refused with `architecture_mismatch`.
- Only the explicit `architecture-independent` class drops arch from the key (same key across
  archs). Sharing requires **hash verification**: the job must carry `hashVerified: true` and a
  valid `outputHash`; the entry must also carry `hashVerified: true`; and the entry
  `integrityHash` must equal the job `outputHash`. Unverified → fail closed
  (`architecture_independent_unverified`, null key) or entry quarantined.

### 3.3 When is a hit valid?

All of: key equals computed key; `repoId` + `scopeId` match; artifactClass matches; for binary
classes arch/os/suite match; entry passes metadata integrity validation (not quarantined); entry
`integrityHash === job.outputHash`; entry not stale (`now >= createdAt + entry.ttlMs`);
`now - createdAt < job.ttlMs`; entry not created in the future. Otherwise a miss with an explicit
reason (`entry_stale`, `entry_exceeds_job_ttl`, `entry_in_future`, `entry_quarantined`,
`integrity_mismatch`, `scope_mismatch`, `architecture_mismatch`, `no_matching_entry`, …).
The `missReasons` detail lists mismatches per candidate entry (sorted by entry ref).

### 3.4 Secrets & corruption quarantine

- Any secret-like **field name** (`password`, `secret`, `apiKey`, `token`, `authorization`,
  `privateKey`, …) or **plaintext marker** (`ghp_…`, `github_pat_…`, `sk-…`, `AKIA…`, `npm_…`,
  `Bearer …`, a PEM private-key header, `password=…` / `token=…`, …) in a job → status
  `rejected`, reason `secret_material`, `cacheKey: null`. Only the offending **path** is reported
  (`secretPaths`); values are never echoed into the report.
- The same scan on an entry → quarantined (`secret_material`).
- Entries are quarantined (`cache.quarantined`) and never used for hits when: key malformed;
  `metadataHash` missing/invalid/mismatched; integrity hash missing/invalid; corrupt flag;
  arch-independent unverified; invalid size/time/counters/activeRefs/protected flag; missing
  mandatory metadata. `metadataHash = sha256(canonical immutable metadata document)` where the
  document is produced by `ciCacheEntryMetadata(entry)` (mutable counters `hits`, `misses`,
  `lastAccessedAt`, `protected`, `activeRefs` are excluded). Callers compute it with
  `computeCICacheEntryMetadataHash(entry)`. Mutating an immutable field invalidates the hash.

### 3.5 In-flight dedupe — attach only, never cancel

Among **misses** that share a key, one leader is elected: an in-flight job if any exists
(earliest `createdAt`, then smallest job id), otherwise the earliest-created job. Other members
get `status: 'attach'`, `attachToJobId`, `dedupeGroupKey`, `attachLeaderInFlight`; the leader gets
`dedupeLeaderFor`. `inFlightDedupe.groups[]` lists leader / members / attached.
`inFlightDedupe.cancellationSuggested` is **false** and every decision has
`cancellationSuggested: false`; there is no cancel action in the report.
Jobs whose evidence is required by an active (in-flight) candidate (`evidenceRequiredBy`) are
flagged `evidenceRequiredByActiveCandidates: true` / group `evidenceProtectedJobIds` and are only
ever attached, never cancelled. `inFlight: true` (or `state`/`status` `'in-flight'`/`'running'`)
marks an active job. Hits are not deduped against misses (both cache readers just hit).

### 3.6 Eviction planning — no mutation

Inputs `policy.maxCacheBytes` (alias `sizeCapBytes`, `maxBytes`), `policy.maxEntries`,
`policy.protectActiveRefs` (default true). Over usable (non-quarantined) entries:
1. TTL-expired, unprotected entries are marked `ttl_expired` first (even with no cap).
2. If over `maxCacheBytes`: evict least-recently-used (`lastAccessedAt`, then `createdAt`, then
   ref) with reason `size_cap_lru` until it fits.
3. If over `maxEntries`: evict LRU with `max_entries_lru`.
Never evicted: `protected: true`, non-empty `activeRefs` (while `protectActiveRefs`), entries
matched as plan hits. If protection keeps the store over cap the report says so:
`capSatisfied: false`, `overByBytes` / `overByEntries`, `retainedProtectedEntryRefs`,
`retainedProtectedReasons`. Nothing in the input is mutated; the report is deeply frozen.

### 3.7 Metrics and bytes saved

- `metrics.suppliedCounters` aggregates only the `hits` / `misses` actually supplied by entries
  (never invented): totals, `hitRate` (null when not computable), `complete`, counted/skipped,
  `byEntry`. Nothing supplied → `hits: null, misses: null, hitRate: null`.
- `metrics.planDecisions` counts this plan's decision statuses (`hits`, `misses`, `attaches`,
  `rejected`, `hitRate`).
- `estimatedBytesSaved` = sum of supplied `entry.sizeBytes` for **distinct** entries matched by
  hits (repeated hits on one entry credited once; zero when nothing hits). Misses contribute 0.
  It is not a time measurement; **no speedup is claimed** (`speedupClaimed: false`, no speedup
  field, `sideEffects: false`).

### 3.8 Determinism / freezing

Decisions sorted by `jobId` (then digest); quarantine and evictions sorted by entry ref with
explicit total orders; dedupe groups sorted by cache key; no positional index appears in the
report. Reordering `jobs` / `entries` produces byte-identical JSON. Report is deeply frozen
(`Object.freeze` recursively); caller objects may be deeply frozen and are never mutated. The
report contains ISO strings / numbers only, no Date instances.

### 3.9 Public exports

`planCICache` (named + default), `deriveCICacheKey`, `computeCICacheKey`,
`ciCacheEntryMetadata`, `computeCICacheEntryMetadataHash`, `sha256Hex`,
`CI_CACHE_REPORT_SCHEMA`, `CI_CACHE_REPORT_VERSION`, `CI_CACHE_POLICY_VERSION`,
`CI_CACHE_KEY_SCHEMA`, `CI_CACHE_KEY_PREFIX`, `CI_CACHE_ARTIFACT_CLASSES`,
`CI_CACHE_ARCHITECTURE_INDEPENDENT`, `CI_CACHE_DEFAULT_POLICY`, `CICachePolicyError`.

Errors: invalid `now` → `CICachePolicyError('invalid_now')`; invalid policy / conflicting aliases
→ `invalid_policy`; non-array jobs/entries → `invalid_jobs` / `invalid_entries`; non-object input →
`invalid_input`. Per-job data problems never throw — they fail closed to a miss.

## 4. Tests (106, deterministic, Device B)

One `node:test` file, deterministic literal timestamps, `node:crypto` only used in the test to
verify the module's self-contained SHA-256. Coverage by group:

- exports/constants, SHA-256 vectors, key shape/stability, canonicalisation (hash spellings)
- **key changes for each input field** (15 dynamically generated tests: repoId, scopeId,
  commitSha, treeHash, sourceHashes, dependencyLockfileHashes, toolchainVersions,
  runtimeVersions, os, arch, buildFlags, buildFlags order, configHashes, suiteId, artifactClass)
- non-input metadata excluded from the address; array-form maps
- architecture isolation + architecture-independent gating/hash verification (6 tests)
- baseline hit, TTL stale + boundary + zero TTL, job TTL, future createdAt, integrity mismatch,
  corrupt duplicate alongside a valid hit
- corruption quarantine: tampered metadataHash, flagged corrupt, state corrupt, missing
  metadataHash, malformed/missing integrity hash, missing metadata fields, missing
  timestamps/counters, invalid key, size mutation detection
- missing outputHash, invalid lifecycle inputs
- unknown/missing inputs fail closed: missing/invalid fields, unknown class, malformed maps,
  wrong flag type, null/no-id jobs, zero fabricated keys
- scope isolation: repoId, scopeId, same-key cross-scope crafted entries, null vs scoped
- in-flight dedupe: leader selection (in-flight vs queued, earliest createdAt, id tie-break),
  attach semantics, evidence-protected flag, 3-member group, distinct keys, hits not deduped
- secrets: token in buildFlags, secret-like field name, private-key marker, secret in entry,
  secret-looking entry key, no echo of values, clean flags not flagged
- eviction: LRU by size cap, TTL-first, protected active refs / explicit protected / plan-hit
  protection, over-cap reporting, maxEntries, no cap no eviction, `sizeCapBytes` alias,
  quarantined excluded
- metrics: supplied counters summed, missing counters skipped / nulls, zero totals → null rate,
  plan decision counts, byte savings with distinct entries / no double count / zero size,
  no speedup claim
- determinism: reordering → byte-identical JSON, decisions sorted, deep freeze, frozen input
  no mutation, JSON-serializable no Dates, `now` as ISO / Date / epoch ms equal
- policy/argument validation, empty plan
- metadata-hash helper correctness; static purity scan (zero imports, no clock/random/timers/IO,
  sideEffects:false, exports present)

All 106 pass on Device B after the gate fix, both pre-commit and post-commit (see `evidence.json`
for exact durations). The identical test bytes also passed in the local `/tmp` scratch copy.

## 5. Verification commands (Device B)

```bash
cd ~/vanthor/work/device-b-ci-cache-policy
/usr/local/bin/node --check packages/shall-product/src/ciCachePolicy.js
/usr/local/bin/node --check packages/shall-product/test/ciCachePolicy.test.js
/usr/local/bin/node --test packages/shall-product/test/ciCachePolicy.test.js
# → ℹ tests 106  ℹ pass 106  ℹ fail 0  ℹ duration_ms 180.652362
/usr/local/bin/node scripts/secret-scan.mjs
# → secret scan passed: 3081 tracked text files, 0 findings (current tree only)
```

- `node-check.txt` — post-commit `node --check` both files OK, Node v24.15.0, HEAD `b294191a…`.
- `exact-command-stdout.txt` / `exact-command-stderr.txt` — the exact required test command
  (default reporter, post-commit at `b294191a`; stderr empty).
- `test-stdout.txt` / `test-stderr.txt` — same suite with `--test-reporter=spec` (named pass
  list; stderr empty).
- `secret-scan.txt` / `secret-scan-stderr.txt` — **actual** `node scripts/secret-scan.mjs` on B
  after the fix: 0 findings, 3,081 tracked text files, exit 0 (stderr empty). Node is invoked by
  its explicit `/usr/local/bin/node` path because it is not on the non-interactive ssh PATH.
- `gate-fix.txt` — the Lead finding, the one-line fixture change, preserved assertions, and the
  fact that neither the scanner rules nor module detection changed.
- `purity-check.txt` — static scan of the committed source bytes: imports 0, forbidden hits NONE,
  `sideEffects: false` present, exports present.
- `local-verify.txt` — bundle verify + temp-clone fetch: head `b294191a`, tree `023d4345`, parent
  `788633a2`, grandparent `45f42ad8`; both blobs byte-identical to the authorised draft.
- `ci-cache-policy.diff` — cumulative `git diff 45f42ad8 b294191a` (final content; supersedes
  the first-candidate diff). `bundle` also contains the first commit `788633a2`.
- `remote-state-after.txt`, `siblings-invariance.txt`, `base-transfer.txt` — transfer and
  sibling-worktree evidence.
- `device-b-commit.txt` — new commit identity (SHA, tree, parent, author, dates, stats).
- `manifest.json` — sha256 inventory of every file in this directory except manifest.json itself.

## 6. Transfer, bundle and reconciliation

- Base: local coordination worktree `.worktrees/worker-814-device-b-cache-policy`, branch
  `swarm/device-b-ci-cache-policy` at `45f42ad8…` (verified).
- Thin bundle `7632f1dd..refs/heads/swarm/device-b-ci-cache-policy` (58 commits, 1,341,089 bytes,
  sha256 `13f96242…24fe`; prerequisites `7632f1dd…`, `40b35a32…` both present on B; staging
  artifact not committed), scp'd to `~/vanthor/tmp/w814-cache-policy/base-thin.bundle`
  (1 attempt, hash matched), fetched into `~/vanthor/repos/vanthor.git`, new independent
  worktree `~/vanthor/work/device-b-ci-cache-policy` at exactly `45f42ad8…`, branch
  `swarm/device-b-ci-cache-policy`, clean. Four existing Device B worktrees untouched.
- SSH interruption reconciled mid-task: worktree still at 45f42ad8 clean, bundle present, no
  duplicate worktree. Then files transferred (sha256 matched), tests, commit, bundle + diff
  returned via scp.
- Gate fix: fixed test file scp'd to the same B worktree, pre-commit checks, follow-up commit
  `b294191a…`, post-commit checks, regenerated bundle `45f42ad8..b294191a` and cumulative diff,
  returned via scp.
- Returned bundle `device-b-ci-cache-policy.bundle` verified locally (git bundle verify; temp
  clone fetch) → HEAD `b294191a…`, tree `023d4345…`, parent `788633a2…`, grandparent
  `45f42ad8…`; two commits; cumulative diffstat 2 files / 2,494 insertions; blobs identical to
  draft. Local `/tmp` draft file hashes match B's committed files.
- Writes on Device B: only under `~/vanthor/` (worktree, `~/vanthor/tmp/w814-cache-policy`,
  bare repo fetch + `git worktree add`). No sudo/router/Kiorly, no network/download, no push,
  no PR/merge, no fetch origin, no `gh`.

## 7. Limits / what is NOT claimed

- Module is new-only and **unwired** (no index export added; new-files-only scope). Not integrated
  — Lead/w815 gates decide.
- Only the targeted 106-test file ran on Node v24.15.0 (Device B, Darwin x86_64); no full-repo
  suite was run. The secret scan covers the tracked text tree (current tree only).
- Pure planning: nothing is stored/fetched/deleted/cancelled/executed. Quarantine and eviction are
  recommendations in a frozen report; input entries are never mutated.
- `estimatedBytesSaved` is derived from supplied `entry.sizeBytes` of distinct matched entries —
  not a measured rebuild time and **not a speedup**.
- "Hash-verified" architecture-independent sharing compares supplied hashes
  (`job.outputHash === entry.integrityHash`) and requires `hashVerified: true`; the module does
  not re-hash artifact bytes.
- 1,341,089-byte thin base transfer bundle is a `/tmp` staging artifact, intentionally not
  committed.
- An SSH interruption occurred mid-task; state was reconciled before resuming (no data loss).
- Gate fix changed only the synthetic fixture literal; no scanner rule, allowlist or module
  detection was modified or weakened.
- The earlier local evidence commit `8f91e506…` remains in local coordination history with the
  superseded diff; the current tree carries the final cumulative diff and is scan-clean.

## 8. Handoff

Lead/w815: fetch `device-b-ci-cache-policy.bundle` and verify `b294191a…` is HEAD with both
commits present, inspect `ci-cache-policy.diff` (cumulative), confirm the on-B secret scan
transcript in `secret-scan.txt`, and gate integration. The coordination branch adds only this
evidence directory. No action was taken outside the assigned branch.
