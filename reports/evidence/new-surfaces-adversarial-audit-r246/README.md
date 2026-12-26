# W857 evidence — new-surfaces adversarial audit (round 246)

All files here are produced by the audit-only worker `w857-new-surfaces-audit`
(worktree `.worktrees/worker-857-new-surfaces-adversarial-audit`, branch
`swarm/new-surfaces-adversarial-audit`, base HEAD `46de4267`). No product source
was modified. Synthetic temp dirs, in-memory SQLite and the in-repo loopback
IdP were the only fixtures; the real Help source/review store were read (and
hashed) only.

| File | What it is |
|---|---|
| `w857-audit-suite.txt` | Standalone run of `apps/local-runtime/test/w857-new-surfaces-adversarial-audit.test.js` — **17 tests, 17 pass, 0 fail**. |
| `relevant-existing-tests.txt` | New suite plus the 16 most relevant existing suites (token/budget/storage/Help review API+UI, promotion CLI, auth-gate extraction, mission-view wiring) — **212 tests, 210 pass, 0 fail, 2 skipped** (opt-in W850 live real-route E2E). |
| `auth-app-regression-tests.txt` | `app.test.js`, `v64-auth-route-gate`, `v64-auth-runtime`, `v64-security-matrix`, `v10-w761-owner-only-load-gating` — **47 pass, 0 fail**. |
| `repro-output.txt` / `repro-findings.json` | Deterministic reproduction of the 7 confirmed findings (`node scripts/audit/w857-new-surfaces-adversarial-repro.mjs`, exit 0). |
| `method-surface-probe.json` | Raw method/HEAD/OPTIONS + CSRF/origin probe result (observation G1/G2). |
| `summary.json` | Machine-readable audit summary, findings index and unchanged real-file hashes. |

## Reproduction commands

```bash
# new audit invariants
node --test --test-reporter=spec apps/local-runtime/test/w857-new-surfaces-adversarial-audit.test.js

# confirmed findings (asserts the BUGGY behaviour; exit 0 = all 7 reproduced)
node scripts/audit/w857-new-surfaces-adversarial-repro.mjs \
  # optional JSON: W857_REPRO_JSON=reports/evidence/new-surfaces-adversarial-audit-r246/repro-findings.json

# relevant existing suites (see file list at the top of relevant-existing-tests.txt output)
```

## Reading the findings

Findings are documented with severity, exact file/line and fix direction in
[`docs/implementation/workstreams/w857-new-surfaces-adversarial-audit.md`](../../../docs/implementation/workstreams/w857-new-surfaces-adversarial-audit.md).
F1 `elapsedMs` is machine-dependent; the interpreter ran the same 20,000-row ×
100-budget case at 21,846 ms and 22,210 ms in two runs (median not computed).
The relative magnitude (two phases of the same suite take ~2.5 s total) is the
point, not the exact number.

F10 (observation): `docs/help/shall-help.v1.json` sha256
`0258c2a9…cff7f`, review store `ce055f51…beb`, prep `0efab6de…0ad4` (full hashes
in `summary.json`) — unchanged before/after the whole audit run.
