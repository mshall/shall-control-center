# W861 — evidence for W857 audit F3/F6/F7 fixes

Local-only, synthetic temp trees, no network/credentials/spend. Base HEAD
`add66668fd0b8e68147336520c506ef2d83f17fb` on
`swarm/fix-scanner-storage-audit-findings`, Node v24.15.0, darwin arm64,
2026-12-26 (Asia/Dubai).

| File | What it is |
|---|---|
| `w861-tests.txt` | New W861 regression suite only: **8 tests, 8 pass, 0 fail**, exit 0 |
| `focused-tests.txt` | W861 + W853 scanner + W853 API + W845 + W847 UI: **59 tests, 59 pass, 0 fail**, exit 0 |
| `w857-audit-suite.txt` | Unchanged W857 audit suite: **17 tests, 17 pass, 0 fail**, exit 0 |
| `w850-default.txt` | W850 opt-in live E2E default: 2 skipped, exit 0 |
| `w857-repro-after-fix.txt` | Unchanged W857 repro script after the fix: **exit 1** — F3/F6 assertions flip to fixed values; F7 prints null projections then the old assertion crashes on `BigInt(null)`; F1/F2/F4/F5 still reproduce (other owners) |
| `secret-scan.txt` | `node scripts/secret-scan.mjs` → passed: 4021 tracked text files, 0 findings |
| `git-diff-check.txt` | `git diff --check` → exit 0 |
| `summary.json` | Machine-readable snapshot (test counts, finding verdicts, file sha256) |

Headline after-fix values from the unchanged repro:

- F3 numeric `now`, no clock: `measured:false, entries:0, reasons:['limit:max-duration'], durationMs:9`
  (was `measured:true, entries:20000`).
- F3 backwards clock: `measured:false, entries:0, reasons:['limit:max-duration','clock-non-monotonic'], durationMs:0`
  (was `measured:true, entries:20000`).
- F6 raced scan: `bytes:4, measured:false, files:1` (was `bytes:1028, measured:true, files:2`).
- F7: `projectedDeviceUsedBytes:null`, `deviceBudgetHeadroomBytes:null`,
  `requestedBytes:9007199254740991` (was non-safe `9007699254740992`).

The full reasoning, residual ABA caveat and test design are in
`docs/implementation/workstreams/w861-scanner-storage-audit-fixes.md`.
