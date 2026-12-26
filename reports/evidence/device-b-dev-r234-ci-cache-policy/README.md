# DEVICE-B-CI-CACHE-POLICY — w814 evidence (r234)

**Status:** device B built, tested, committed — **awaiting Lead/w815 gate**. Not integrated.
**Tree:** `tree-5b69afa374319480` · **Worker:** `w814-device-b-cache-policy`
**Device B commit:** `788633a252c7267647997dde94e6c408f84180e1`
**Tree:** `8ae9313c04ba4ff5b33e51ea394c29fd62aee8c1` · **Parent:** `45f42ad8ba80e03b0d4d9aa3fa47806c3870e4d9`
**Branch (Device B):** `swarm/device-b-ci-cache-policy` at `/Users/shall/vanthor/work/device-b-ci-cache-policy`

Evidence labels: `BUILT_ON_DEVICE_B`, `TESTED_ON_DEVICE_B`, `NOT_INTEGRATED`, `AUTHORED_VIA_SSH`.

---

## 1. Result in one screen

| Item | Value |
|---|---|
| New source | `packages/shall-product/src/ciCachePolicy.js` — 1,319 lines, 49,157 bytes, sha256 `bbde58e7…37a91` |
| New tests | `packages/shall-product/test/ciCachePolicy.test.js` — 1,175 lines, 53,462 bytes, sha256 `09bf13bc…4ef3` |
| Diffstat | 2 files changed, 2,494 insertions(+), 0 deletions |
| Tests on Device B | **106 tests, 106 pass, 0 fail** — `/usr/local/bin/node --test packages/shall-product/test/ciCachePolicy.test.js` |
| Test duration | 181.4 ms (exact command, post-commit); 175.3 ms (spec reporter) |
| Syntax | `node --check` OK for source and test (Node v24.15.0) |
| Bundle | `device-b-ci-cache-policy.bundle` — 24,553 bytes, sha256 `9b242228…4f35`, verified in a temp clone |
| Diff | `ci-cache-policy.diff` — 105,599 bytes, sha256 `25ae4d39…edd3` |
| Local coordination commit | evidence directory only (this directory); no product file edited locally |
| Integration | none — no push, no PR, no merge, no fetch origin, no `gh` |

## 2. What the module does

`planCICache({ now, jobs, entries, policy })` → deeply frozen, deterministic report.
Pure: **zero imports** (self-contained SHA-256), injected `now` only, no clock/random/timers/fs/net,
`sideEffects: false`, `speedupClaimed: false`. It plans; it never stores, deletes, cancels or runs.

### 2.1 Content-addressed key (all build inputs → `ci1:<sha256>`)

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

### 2.2 Architecture isolation

- Binary classes (`package-download`, `build-intermediate`, `test-result`, `static-analysis`):
  `arch` is in the key, and a hit additionally requires the entry's declared arch to equal the
  job's arch. `arm64` / `x86_64` artifacts are never shared. A same-key entry claiming the other
  arch is refused with `architecture_mismatch`.
- Only the explicit `architecture-independent` class drops arch from the key (same key across
  archs). Sharing requires **hash verification**: the job must carry `hashVerified: true` and a
  valid `outputHash`; the entry must also carry `hashVerified: true`; and the entry
  `integrityHash` must equal the job `outputHash`. Unverified → fail closed
  (`architecture_independent_unverified`, null key) or entry quarantined.

### 2.3 When is a hit valid?

All of: key equals computed key; `repoId` + `scopeId` match; artifactClass matches; for binary
classes arch/os/suite match; entry passes metadata integrity validation (not quarantined); entry
`integrityHash === job.outputHash`; entry not stale (`now >= createdAt + entry.ttlMs`);
`now - createdAt < job.ttlMs`; entry not created in the future. Otherwise a miss with an explicit
reason (`entry_stale`, `entry_exceeds_job_ttl`, `entry_in_future`, `entry_quarantined`,
`integrity_mismatch`, `scope_mismatch`, `architecture_mismatch`, `no_matching_entry`, …).
The `missReasons` detail lists mismatches per candidate entry (sorted by entry ref).

### 2.4 Secrets & corruption quarantine

- Any secret-like **field name** (`password`, `secret`, `apiKey`, `token`, `authorization`,
  `privateKey`, …) or **plaintext marker** (`ghp_…`, `github_pat_…`, `sk-…`, `AKIA…`, `npm_…`,
  `Bearer …`, `-----BEGIN … PRIVATE KEY-----`, `password=…` / `token=…`, …) in a job → status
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

### 2.5 In-flight dedupe — attach only, never cancel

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

### 2.6 Eviction planning — no mutation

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

### 2.7 Metrics and bytes saved

- `metrics.suppliedCounters` aggregates only the `hits` / `misses` actually supplied by entries
  (never invented): totals, `hitRate` (null when not computable), `complete`, counted/skipped,
  `byEntry`. Nothing supplied → `hits: null, misses: null, hitRate: null`.
- `metrics.planDecisions` counts this plan's decision statuses (`hits`, `misses`, `attaches`,
  `rejected`, `hitRate`).
- `estimatedBytesSaved` = sum of supplied `entry.sizeBytes` for **distinct** entries matched by
  hits (repeated hits on one entry credited once; zero when nothing hits). Misses contribute 0.
  It is not a time measurement; **no speedup is claimed** (`speedupClaimed: false`, no speedup
  field, `sideEffects: false`).

### 2.8 Determinism / freezing

Decisions sorted by `jobId` (then digest); quarantine and evictions sorted by entry ref with
explicit total orders; dedupe groups sorted by cache key; no positional index appears in the
report. Reordering `jobs` / `entries` produces byte-identical JSON. Report is deeply frozen
(`Object.freeze` recursively); caller objects may be deeply frozen and are never mutated. The
report contains ISO strings / numbers only, no Date instances.

### 2.9 Public exports

`planCICache` (named + default), `deriveCICacheKey`, `computeCICacheKey`,
`ciCacheEntryMetadata`, `computeCICacheEntryMetadataHash`, `sha256Hex`,
`CI_CACHE_REPORT_SCHEMA`, `CI_CACHE_REPORT_VERSION`, `CI_CACHE_POLICY_VERSION`,
`CI_CACHE_KEY_SCHEMA`, `CI_CACHE_KEY_PREFIX`, `CI_CACHE_ARTIFACT_CLASSES`,
`CI_CACHE_ARCHITECTURE_INDEPENDENT`, `CI_CACHE_DEFAULT_POLICY`, `CICachePolicyError`.

Errors: invalid `now` → `CICachePolicyError('invalid_now')`; invalid policy / conflicting aliases
→ `invalid_policy`; non-array jobs/entries → `invalid_jobs` / `invalid_entries`; non-object input →
`invalid_input`. Per-job data problems never throw — they fail closed to a miss.

## 3. Tests (106, deterministic, Device B)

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

All 106 pass on Device B both pre-commit (215.4 ms) and post-commit (181.4 ms). Local scratch copy
of the identical bytes also passed (72.3 ms, not authoritative).

## 4. Verification commands (Device B)

```bash
cd ~/vanthor/work/device-b-ci-cache-policy
/usr/local/bin/node --check packages/shall-product/src/ciCachePolicy.js
/usr/local/bin/node --check packages/shall-product/test/ciCachePolicy.test.js
/usr/local/bin/node --test packages/shall-product/test/ciCachePolicy.test.js
# → ℹ tests 106  ℹ pass 106  ℹ fail 0  ℹ duration_ms 181.416375
```

- `node-check.txt` — post-commit `node --check` both files OK, Node v24.15.0, HEAD `788633a2…`.
- `exact-command-stdout.txt` / `exact-command-stderr.txt` — the exact required command
  (default reporter, post-commit; stderr empty).
- `test-stdout.txt` / `test-stderr.txt` — same suite with `--test-reporter=spec` (nice named
  pass list; stderr empty).
- `purity-check.txt` — static scan of the committed source bytes: imports 0, forbidden hits NONE,
  `sideEffects: false` present, exports present.
- `local-verify.txt` — bundle verify + temp-clone fetch: commit/tree/parent exact, both blobs
  byte-identical to the authorised draft; `ci-cache-policy.diff` `git diff` of the commit.
- `remote-state-after.txt`, `siblings-invariance.txt`, `base-transfer.txt` — transfer and
  sibling-worktree evidence.
- `device-b-commit.txt` — commit identity (SHA, tree, parent, author, dates).
- `manifest.json` — sha256 inventory of every file in this directory except manifest.json itself.

## 5. Transfer & reconciliation

- Base: local coordination worktree `.worktrees/worker-814-device-b-cache-policy`, branch
  `swarm/device-b-ci-cache-policy` at `45f42ad8…` (verified).
- Thin bundle `7632f1dd..refs/heads/swarm/device-b-ci-cache-policy` (58 commits, 1,341,089 bytes,
  sha256 `13f96242…24fe`; prerequisites `7632f1dd…`, `40b35a32…` both present on B; staging
  artifact not committed), scp'd to `~/vanthor/tmp/w814-cache-policy/base-thin.bundle`
  (1 attempt, hash matched), fetched into `~/vanthor/repos/vanthor.git`, new independent
  worktree `~/vanthor/work/device-b-ci-cache-policy` at exactly `45f42ad8…`, branch
  `swarm/device-b-ci-cache-policy`, clean. Four existing Device B worktrees untouched.
- Recursion-safe reconcile after the SSH interruption: worktree still at 45f42ad8 clean, bundle
  present; no duplicate worktree. Then files transferred (sha256 matched), tests run, commit,
  bundle + diff returned via scp.
- Returned bundle `device-b-ci-cache-policy.bundle` verified locally (git bundle verify; temp
  clone fetch) → HEAD 788633a2…, tree 8ae9313c…, parent 45f42ad8…, diffstat 2 files / 2,494
  insertions, blobs identical to draft.
- Writes on Device B: only under `~/vanthor/` (worktree, `~/vanthor/tmp/w814-cache-policy`,
  bare repo fetch + `git worktree add`). No sudo/router/Kiorly, no network/download, no push,
  no PR/merge, no fetch origin, no `gh`.

## 6. Limits / what is NOT claimed

- Module is new-only and **unwired** (no index export added; new-files-only scope). Not integrated
  — Lead/w815 gates decide.
- Only the targeted 106-test file ran on Node v24.15.0 (Device B, Darwin x86_64); no full-repo
  suite was run.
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
- Node tests executed on Device B; local scratch run of identical bytes is supplementary only.

## 7. Handoff

Lead/w815: verify `git show 788633a252c7267647997dde94e6c408f84180e1` from the returned bundle,
inspect `ci-cache-policy.diff`, and gate integration (the coordination branch adds this evidence
directory only). No action was taken outside the assigned branch.
