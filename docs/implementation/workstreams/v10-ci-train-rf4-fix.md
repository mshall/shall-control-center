# CI Train RF4 fix — closed-history merge-SHA binding

- **Task:** CI-TRAIN-RF4-FIX (w644)
- **Base:** `5fbac3bfc32b11b10a708d303f86fad084e45aef`
- **Branch:** `swarm/v10-ci-train-rf4-fix`
- **Scope:** local-only; no push, PR, merge, remote call, network, browser, Keychain, or full `npm test`.
- **Status:** VERIFIED_TEST (targeted keychain-free suites only)

## 1. Defect (RF4 from w642 revalidation)

`applyRecordMerged` in `scripts/ci/pr-train.mjs` closed-history idempotent
repeat guarded the equality check with `if (closed.mergeSha && …)`. A closed
history entry carrying `mergedAt` but no recorded `mergeSha`
(legacy/corrupt/hand-edited local state) skipped the check and returned
`{ ok: true, idempotent: true }` for **any** expected merge SHA; the CLI
`record-merged` exited 0 with `idempotent: true`.

Expected: a closed entry without a recorded non-empty `mergeSha` cannot prove
the repeat is the same SHA and must fail closed without mutating state.

## 2. Fix — `scripts/ci/pr-train.mjs`

In the `if (closed)` branch of `applyRecordMerged`:

- `mergeSha` is read as a trimmed string only when `closed.mergeSha` is a
  string. If that recorded value is empty (missing, `null`, blank, non-string),
  return `{ ok: false, errors: [{ code: 'closed-history-merge-sha-missing', … }] }`.
- A non-empty recorded SHA is compared case-insensitively to the expected SHA.
  Equality still returns `{ ok: true, idempotent: true, state: current }` with no
  timestamp or state change; inequality still returns `merge-sha-mismatch`.
- No state is saved on any reject (the CLI only saves `result.state` when
  `result.ok` and `!result.idempotent`; the pure function clones its input).
- Normal `applyRecordMerged` writers, the open-train path, `evaluateMainRun`,
  and every other command are unchanged.

## 3. Tests — `apps/local-runtime/test/v10-ci-train-revalidation.test.js`

The `RF4 NEW FINDING (low)` test was replaced by
`RF4 FIXED: a closed history entry without a recorded mergeSha fails closed;
same-SHA repeat stays idempotent`. All other tests are unchanged.

Covered:

- Pure call with `history[0].mergedAt` and `history[0].mergeSha` deleted →
  `ok:false`, `closed-history-merge-sha-missing`, not `idempotent:true`, input
  JSON unchanged.
- Same shape with recorded `mergeSha` = `null`, `''`, `'   '`, `0`, `false`,
  `42` → same fail-closed code, state unchanged.
- Control: normally closed record (recorded `mergeSha: MERGE`) repeated with
  the same SHA → `ok:true, idempotent:true`, serialized state byte-identical;
  different SHA → `merge-sha-mismatch`, state unchanged.
- CLI: missing recorded SHA + arbitrary `--merge-sha` → exit **2**,
  `reasons` includes `closed-history-merge-sha-missing`, no `idempotent:true`,
  state file byte-identical; normal same-SHA repeat → exit **0**,
  `idempotent:true`, state file bytes unchanged; wrong SHA → exit **2**
  `merge-sha-mismatch`, state file bytes unchanged.

## 4. Verification actually run

```bash
node --test \
  apps/local-runtime/test/v10-ci-train-revalidation.test.js \
  apps/local-runtime/test/v10-ci-train-independent-audit.test.js \
  apps/local-runtime/test/v10-ci-train-admission.test.js \
  apps/local-runtime/test/v10-ci-governance.test.js \
  apps/local-runtime/test/v10-ci-metrics.test.js
# tests 116, pass 116, fail 0, cancelled 0, skipped 0, todo 0
```

- Revalidation file alone: `tests 28, pass 28, fail 0`.
- `git diff --check`: exit 0.
- `node scripts/secret-scan.mjs`: passed, 0 findings (run before commit).

No network, Keychain, browser, `gh` subprocess, or full `npm test` was used;
all GitHub/`gh` answers were injected fixtures.

## 5. Residuals

- Not addressed here (out of scope, unchanged): duplicate-release TOCTOU
  (R-L6), voluntary local coordinator state without an inter-process lock,
  metrics compare warnings, merge polling timeout leaving the train open,
  `--pr` override not tied to the open train's recorded PR, and the documented
  F3 short/empty last-page boundary.
- A closed state entry with a **wrong but recorded** SHA still returns
  `merge-sha-mismatch`; only an exact same-SHA repeat is idempotent.
- No rollout, remote state, or after-window metric claim is made.
