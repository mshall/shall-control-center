# W861 — fix W857 audit findings F3, F6, F7 (storage scanner + admission preview)

**Status:** BUILT + TESTED LOCALLY (unmerged) · **Task:** FIX-AUDIT-F3-F6-F7 ·
**Tree:** `tree-5b69afa374319480` · **Worker:** `w861-scanner-storage-audit-fixes` ·
**Branch:** `swarm/fix-scanner-storage-audit-findings` · **Base HEAD:** `add66668fd0b8e68147336520c506ef2d83f17fb` (verified) ·
**As of:** 2026-12-26 (Asia/Dubai) · Node v24.15.0 · darwin arm64.
**Mode:** local-only — no push/PR/fetch/origin/gh, no Kiorly, zero spend/credentials/network;
temp dirs only; no full L4; no pins/R01 edits; **no `app.js`/`v3-client` edit**; W857 audit
test/repro/evidence untouched.

## 1. Answer first

F3, F6 and F7 are fixed in the two files owned by this wave:

| Finding | Before | After |
|---|---|---|
| **F3** numeric `now` + no `clock` | `elapsedMs` frozen at 0 → 20,000 entries scanned with `maxDurationMs:1`, `measured:true` | duration clock is the monotonic process clock (`performance.now`), independent of `now`; 20k-entry repro now stops at **0 entries**, `measured:false`, reason `limit:max-duration`; `now` only sets `generatedAt` |
| **F3** backwards clock | reset elapsed to 0 → budget defeated | rollback is latched: elapsed never decreases, deadline checks saturate, category stays unmeasured and gets `clock-non-monotonic` (never `measured:true`) |
| **F6** directory symlink TOCTOU | raced scan counted **1028** bytes (4 inside + 1024 outside), `measured:true` | raced scan counts **4** bytes, `measured:false`, reason `error:directory-changed`, `errorCodes:['ECHANGED']`; directory identity (dev+ino) re-verified around readdir/lstat with an O_NOFOLLOW|O_DIRECTORY anchor fd when available and fail-closed verified path traversal for lstat/readdir-only injected fs |
| **F7** MAX_SAFE preview arithmetic | `projectedDeviceUsedBytes` = 9007699254740992 (unsafe/off by one) | unsafe projections are **null** plus explicit reason `projection-unsafe-integer`; safe projections are exact BigInt-verified numbers; `allowed`/`blocked` unchanged |

F1/F2 (w860) and F4/F5 (w862) are other owners' scope and were not touched. The unchanged
W857 repro still reproduces those four, and its F3/F6/F7 assertions now fail (the script exits
1 — see §5 for the exact transcript, including the unchanged F7 check's `BigInt(null)` crash
after it has already printed the null projections).

**Residual (honest):** on this runtime Node exposes no `openat`/`fstatat`, `fs.readdirSync`
does not accept a directory fd, and macOS `/dev/fd/N` has no traverse permission. The anchored
fd is therefore an **identity anchor**, not an fd-relative traverse: readdir/lstat remain
path-based and are bracketed by `lstat(dir)` dev+ino checks against the anchored fd. This
detects and discards the measured swap race (and a same-type directory replacement), but an
attacker able to complete a **swap-and-restore ABA inside one syscall window** could still
escape detection. There is no fully fd-relative traversal available without a native addon
or child process, both out of scope. The only fully trustworthy case remains: no concurrent
writer mutating the scanned roots during the scan. See §4.

## 2. What changed (2 source files)

### 2.1 `apps/local-runtime/src/storageInventoryScanner.js` — F3

- Added a module-level monotonic default clock (`performance.now()` from `node:perf_hooks`,
  `Date.now()` only as a fallback) at the top of the file.
- `budgetClock` is now the explicit `clock` when supplied, otherwise the monotonic default —
  **never** `now`. Numeric/string/Date/function `now` is read once into `startedAtMs` and is
  used only for `generatedAt` (and therefore `scanner.startedAt`).
- `now` additionally accepts an ISO-parseable string (additive, used by the regression tests);
  a finite number / Date / Function behave as before. Invalid `now` still throws `TypeError`.
- Elapsed is accumulated from non-negative deltas instead of `max(0, clock-start)`. A negative
  delta sets a latch (`clockRolledBack`), never resets elapsed; `elapsedMs()` then returns at
  least `maxDurationMs` so every existing deadline check stops fail-closed. At finalisation
  every visited category gets `clock-non-monotonic` and is therefore `measured:false`.
- Exported `STORAGE_INVENTORY_CLOCK_ROLLBACK_REASON = 'clock-non-monotonic'`.
- `durationMs` uses the accumulated elapsed (never negative / reset).
- `storageAdmissionApi` handler now passes `clock: null` when no server clock is configured,
  so the production scanner path also uses the scanner's monotonic default instead of
  `() => Date.now()`.

### 2.2 Same file — F6 directory identity anchoring

- `statIdentity(stat)` = `{dev, ino}`; `matchesDirectoryIdentity(stat, identity)` requires
  `isDirectory() === true` plus dev+ino equality.
- When the injected/real fs exposes `openSync`/`fstatSync`/`closeSync` and `fs.constants`
  has `O_RDONLY|O_DIRECTORY|O_NOFOLLOW` (POSIX: default `node:fs` and wrappers that expose
  them), each accepted directory is opened with
  `O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC` and `fstat`ed. The fd is held only as an
  identity anchor and closed in a `finally` (every path including errors/race).
- Per directory: identity is verified against the anchor before readdir, **after** readdir
  before a single entry is consumed, and after each child `lstat` before its size/directory
  classification is trusted. A dev+ino/type change calls
  `noteError('ECHANGED', 'error:directory-changed')`, sets `stopCategory`, and **discards**
  every entry from the affected readdir.
- Child directories are queued with the identity observed at `lstat`; at pop the anchor fd is
  opened no-follow and its fstat identity must match (ELOOP/ENOTDIR → fail closed). Thus a
  swap after the parent lstat (the W857 repro) fails before any readdir of the swapped path.
- Injected fs without the fd methods (the W853/W857 spies expose only `lstatSync`/`readdirSync`)
  uses the same identity verification from lstat only: verify before+after readdir, verify
  after each child lstat, child dirs carry the expected identity and are re-verified at pop.
  A symlink swap is detected and the category is unmeasured; the outside directory is never
  readdir'd or lstat'd in the repro.
- `symlinksSkipped`/bytes semantics for normal trees are unchanged (W853 scanner tests pass).
- No safe child processes, no fd-relative path hacks (`/dev/fd` was verified unusable on
  macOS: mode 0400, no traverse), no writes, no content reads.

### 2.3 `apps/local-runtime/src/storageAdmissionApi.js` — F7

- Added `exactProjection(terms)`: all-safe-integer operands are summed in `BigInt`; a result
  outside `±Number.MAX_SAFE_INTEGER` becomes `{value:null, unsafe:true}`. Non-integer inputs
  keep the previous Number arithmetic (a finite non-integer passes through; an unsafe integer
  result is nulled).
- Every preview field is computed from the raw operands through it:
  `projectedFreeBytes`, `projectedDeviceUsedBytes`, `projectedCategoryBytes`,
  `headroom.freeBytesAfterRequest`, `freeBytesAboveMinFreeFloor`,
  `categoryCapHeadroomBytes`, `deviceBudgetHeadroomBytes`.
- When any emitted projection is unsafe, `reasons` gains
  `projection-unsafe-integer` (`STORAGE_ADMISSION_UNSAFE_PROJECTION_REASON`); `allowed` still
  comes from the unchanged `evaluateAdmission(...)` result and `blocked = !allowed`
  (semantics preserved — a constructed allowed boundary case stays `allowed:true`).
- Parser and `buildStorageAdmissionReport` validation are unchanged: MAX_SAFE is accepted,
  MAX_SAFE+1 is rejected (400 `invalid_bytes` / `StoragePolicyError`).
- `STORAGE_ADMISSION_LIMITATIONS` updated: metadata-only scanner wording, exact-integer
  projection note, `projection-unsafe-integer` reason.
- `packages/shall-product/src/storageBudget.js` untouched.

## 3. Tests added (new file)

`apps/local-runtime/test/w861-scanner-storage-audit-fixes.test.js` — **8 tests**:

| Test | Covers |
|---|---|
| F3 numeric + ISO-string `now`, no clock | generatedAt preserved; deterministic 4 ms slow-fs wrapper → 1 ms budget stops, `measured:false`, `limit:max-duration`, entries < 3 |
| F3 supplied clock + backwards clocks | supplied advancing clock stops before entry 0; immediate rollback → unmeasured + `clock-non-monotonic`; mid-scan rollback (25 ms accrued, entries 2, bytes 10) stays unmeasured and `durationMs` stays 25 (never reset) |
| F6 lstat/readdir-only fs race | real `rm dir; symlink outside` after lstat; bytes 4 (not 1028), entries 2, directories 1, `error:directory-changed`/`ECHANGED`, `measured:false`, no readdir/lstat under outside, no path leak |
| F6 anchored mode race + control | real fs wrapper with open/fstat/close; control 8 bytes measured; raced 4 bytes unmeasured; open/close parity (no fd leak); anchored path confirmed by opens≥2 |
| F6 same-type directory replacement | dev+ino change detected, replacement content not counted |
| F7 MAX_SAFE blocked case | `projectedDeviceUsedBytes` null, `projectedCategoryBytes` null, device headroom null; every non-null headroom value is a safe integer and matches BigInt; reasons equal pure reasons + unsafe reason; allowed/blocked equals `evaluateAdmission` |
| F7 allowed-overflow boundary | `projectedCategoryBytes = MAX_SAFE + 1` → null + reason while `allowed:true`, `blocked:false` (no semantics change) |
| F7 MAX_SAFE+1 rejection | parser `invalidBytes`, report throws `StoragePolicyError`, handler 400 `storage_admission/invalid_bytes`; MAX_SAFE still 200 with null unsafe projection |

No W853/W845/W857 test file was modified.

## 4. Residual / limits (read before claiming the race is fully closed)

- **ABA window.** With no openat/fstatat the path-based `readdir()`/`lstat()` and the identity
  check are separate syscalls. A swap that **restores** the original directory before the
  check (ABA) can evade detection. A plain swap (the W857 repro, either symlink or same-type
  replacement) is detected and fails closed. Work around this operationally by not scanning
  roots that an untrusted writer is actively racing, or by moving to a native fd-relative
  implementation (not in scope: no native addons, no safe child-process alternative).
- **macOS `/dev/fd/N` attempt:** verified in this session that it is a directory-mode 0400
  entry (no traverse) and `fs.readdirSync` accepts no fd argument — hence the anchor+verify
  design.
- **Identity source:** dev+ino only. FS/OS where ino is not meaningful reduce the detection
  strength (dev+ino would be equal); on win32 O_NOFOLLOW/O_DIRECTORY is not used and the
  verified-path fallback applies.
- **Injected fs** without fd methods gets verified-path traversal only (same ABA caveat); it
  is a trusted server/test seam, not a request input.
- F1/F2/F4/F5 are still open by design (other owners); the W857 audit verdict remains
  PASS_WITH_FINDINGS until they land.
- `categoriesProcessed` G5 was left unchanged (cosmetic, out of scope).
- No live browser (W850 opt-in default skipped), no full L4, no real host scan.

## 5. Verification (local only)

Evidence directory: [`reports/evidence/scanner-storage-audit-fixes-w861/`](../../../reports/evidence/scanner-storage-audit-fixes-w861/) —
`summary.json`, `README.md`, `w861-tests.txt`, `focused-tests.txt`, `w857-audit-suite.txt`,
`w857-repro-after-fix.txt`, `w850-default.txt`, `secret-scan.txt`, `git-diff-check.txt`.

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/w861-scanner-storage-audit-fixes.test.js` | **8 tests, 8 pass, 0 fail**, exit 0 |
| `… w861 + w853-storage-inventory-scanner + w853-storage-inventory-api + w845-storage-admission-api + w847-storage-admission-ui` | **59 tests, 59 pass, 0 fail**, exit 0 |
| W857 audit suite (`w857-new-surfaces-adversarial-audit.test.js`) | **17 tests, 17 pass, 0 fail**, exit 0 (unchanged) |
| W850 live real E2E (default) | 2 tests skipped (opt-in), exit 0 |
| `node scripts/audit/w857-new-surfaces-adversarial-repro.mjs` (unchanged) | **exit 1**; F3/F6 assertions flip, F7 prints null projections then its old `BigInt(null)` check throws; F1/F2/F4/F5 still reproduce |
| `node scripts/secret-scan.mjs` | passed: 4021 tracked text files, 0 findings |
| `git diff --check` | clean (exit 0) |
| `node --check` on both sources + new test | clean |

Repro-after-fix transcript (abridged; full file in evidence):

```
[F3] numericNow: {"measured":false,"entries":0,"reasons":["limit:max-duration"],"durationMs":9}
     clockDateNow: {"measured":false,"entries":0,"reasons":["limit:max-duration"],"durationMs":8}
     backwardsClock: {"measured":false,"entries":0,"reasons":["limit:max-duration","clock-non-monotonic"],"durationMs":0}
     NOT REPRODUCED / CHANGED: numeric `now` … / a backwards clock should defeat the budget
[F6] controlBytes 8 measured:true; racedBytes 4 measured:false racedFiles 1 racedSymlinksSkipped 0
     NOT REPRODUCED / CHANGED: expected … raced 1028 bytes … / stay measured
[F7] acceptedBytes 9007199254740991, projectedDeviceUsedBytes: null,
     deviceBudgetHeadroomBytes: null (exact 9007699254740991 still > MAX_SAFE)
     then TypeError BigInt(null) at w857-new-surfaces-adversarial-repro.mjs:307 (unchanged script) → EXIT 1
```

The F1 (budget forecast) and F2/F4/F5 sections still print their reproduced buggy behaviour;
w861 did not touch those files.

## 6. Files / commit

- `apps/local-runtime/src/storageInventoryScanner.js` (F3 + F6)
- `apps/local-runtime/src/storageAdmissionApi.js` (F7 + handler monotonic default)
- `apps/local-runtime/test/w861-scanner-storage-audit-fixes.test.js` (new, 8 tests)
- `docs/implementation/workstreams/w861-scanner-storage-audit-fixes.md` (this file)
- `reports/evidence/scanner-storage-audit-fixes-w861/` (new evidence)
- Commit SHA: see the branch HEAD reported to the lead (local commit on
  `swarm/fix-scanner-storage-audit-findings`).
- Untouched: W857 audit test/repro/evidence, W853/W845 tests, `app.js`, `v3-client.js`,
  `storageBudget.js`, pins, R01.
