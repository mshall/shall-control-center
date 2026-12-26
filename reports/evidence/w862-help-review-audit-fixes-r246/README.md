# W862 evidence — Help review audit fixes (W857 F4/F5)

Produced by worker `w862-help-review-audit-fixes` in worktree
`.worktrees/worker-862-help-review-audit-fixes` (branch
`swarm/fix-help-review-audit-findings`, base HEAD `add66668`).
All fixtures are synthetic under temp dirs; the real Help source, review store
and prep were read/hashed only. No push/PR/fetch/gh, no network, no credentials.

| File | What it is |
|---|---|
| `relevant-suites.txt` | Combined run of W862 + W838 API + promote + prep/CLI + W852 packaged store + W841 UI + W857 audit suite — **95 tests, 95 pass, 0 fail, 0 skipped**. |
| `w857-repro-after-fix.txt` | Unmodified `node scripts/audit/w857-new-surfaces-adversarial-repro.mjs` after the fix: exit 1; F4 NOT REPRODUCED (3/3 gaps), then the script's own old-200 F5 block throws `TypeError: view.articles is not iterable` before printing the F5 report. F1/F2/F3 were printed as still reproduced before that point. |
| `w857-repro-after-fix-continued.txt` | Run of a **temporary, non-committed** copy of the repro (only its F5 array-spread guarded; deleted immediately, W857 files never modified): F4/F5 NOT REPRODUCED (F5: POST 503, mutation absent, saved store unchanged); F1/F2/F3/F6/F7 still reproduced; exit 1. The trailer line "7 findings reproduced" is a static string printed by the unmodified script; rely on per-finding checks + exit code. |
| `summary.json` | Machine-readable summary, counts, resolved/still-open findings and real-file hashes. |
| `secret-scan.txt` | `node scripts/secret-scan.mjs` output (0 findings). |

## Reproduce

```bash
# all related suites (95 tests)
node --test --test-reporter=spec \
  apps/local-runtime/test/w862-help-review-audit-fixes.test.js \
  apps/local-runtime/test/help-review-api.test.js \
  apps/local-runtime/test/help-review-promote.test.js \
  apps/local-runtime/test/help-review-prep-cli.test.js \
  apps/local-runtime/test/w852-help-review-packaged-store.test.js \
  apps/local-runtime/test/w841-help-review-ui.test.js \
  apps/local-runtime/test/w857-new-surfaces-adversarial-audit.test.js

# W857 repro (asserts BUGGY behaviour, so exit 1 after the fix)
node scripts/audit/w857-new-surfaces-adversarial-repro.mjs
```

## Result

- **F4 resolved**: promotion validation checks all decision fields against the
  highest-seq `decision_recorded` event (note/sourceVersion included), max-seq
  latest selection, contiguous ascending event seq/array order, exact counters,
  strict canonical ISO UTC timestamps, comment/event id integrity; unknown
  fields still reject.
- **F5 resolved**: `loadReviewStore` validates full v1 shape before any read or
  write; API answers fixed 503 `help-review/storage-unavailable` with
  `reason:'store-invalid'` and leaves bytes unchanged; CLI exits 1
  `STORE_INVALID`; valid real/older-snapshot stores still load.
- Real hashes unchanged: source `0258c2a9…cff7f`, store `ce055f51…beb`,
  prep `0efab6de…0ad4` (full values in `summary.json`).
- Residual (outside this worker): W857 F1/F2 (w860), F3/F6/F7 (w861).
