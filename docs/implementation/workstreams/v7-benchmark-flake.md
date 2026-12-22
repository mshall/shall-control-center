# V7 benchmark flake — `node-rest-api` 67/100 under parallel load (w236)

**Status:** BUILT · VERIFIED_TEST — root cause found (ephemeral-port alias on macOS: a wildcard `::` `listen(0)` can be handed a port already owned by a local `127.0.0.1` listener; the 127.0.0.1 fetch then reaches the foreign service, not the benchmark server). Both node REST checks now bind `127.0.0.1` explicitly. Regression test added; 800-run loaded stress passes; benchmark suite 10× repeated 12/12; full parallel suite 2× green (2371 tests / 2331 pass / 0 fail / 40 skipped each).
**Branch:** `swarm/v7-benchmark-flake` · **Base:** `f14749f` · **Worktree:** `.worktrees/worker-236-bench-fix`
**Timeline:** tree `tree-5b69afa374319480` · tasks `e3-release-gates`
**As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0, macOS arm64
**Scope:** `packages/shall-benchmarks/src/fixtures.js`, `packages/shall-benchmarks/test/benchmarks.test.js`, this handoff only.

## 1. Symptom

Under the parallel full-suite command
`node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js`
the benchmark test `runFixture scores a correct model answer end-to-end` intermittently
returned **score 67 instead of 100** (`assert.equal(r.score, 100)`). 67 = 2/3 checks pass.
Standalone the file is 11/11 (pre-fix) green. This has been recorded as a "transient
benchmark 67 vs 100" several times (w63-diagnostics, w157, w227) without a diagnosis.

## 2. Root cause (reproduced and localised)

Not a timeout, not CPU-starvation, not a race in `runFixture` timing.

1. The `node-rest-api` fixture checks (`sum_endpoint`, `validation_400`) started the model's
   HTTP server with `server.listen(0, cb)` — **no host** — which in Node on macOS is a
   wildcard `::` bind on an OS-chosen ephemeral port.
2. On macOS that wildcard bind **can be handed a port that is already LISTENing on
   `127.0.0.1`** in another process (the kernel allows the `::` / `127.0.0.1` pair to
   coexist). On this host DBeaver (`pid 64772`) has held `127.0.0.1:50522` and
   `127.0.0.1:50561` since Dec 18 (`lsof -nP -iTCP:50522 -iTCP:50561`; `netstat` shows tcp4
   LISTEN). A plain loop of `net.createServer().listen(0)` returned **50522 at draw 5497
   and 50561 at draw 5536 out of 20 000 draws** while DBeaver held both.
3. With both sockets bound, macOS routes a connection to `127.0.0.1:<port>` to the
   pre-existing IPv4 loopback listener, not to the benchmark's wildcard listener. The
   check's `fetch('http://127.0.0.1:<port>/sum?...')` therefore received the **foreign
   service's response**:
   - `validation_400` got **HTTP 403 `Not authorized`** (DBeaver on 50522) or **HTTP 404
     empty body** (DBeaver on 50561);
   - the check compares `r.status === 400` and exits 1 → check fail → **67/100**.
   - `module_loads` (no network) always passed; that is why exactly 2/3 checks passed.
4. The failures are immediate, not timeouts: diagnostic reproduction logged
   `LISTENING 50561 after 3 ms → STATUS 404 after 27 ms` and
   `LISTENING 50522 after 12 ms → STATUS 403 after 108 ms`. `fixture.timeoutMs = 15 000`
   was never reached (the full-suite run's passing test took 233 ms).

### Reproduction evidence

Harness: 40 concurrent `runFixture({ fixture: NODEJS_FIXTURES[0], ... })` runs per round
with the stub client used by the test, under 24 CPU-hog child processes (load average
~46). Unmodified base `f14749f`:

| run | rounds × concurrency | failures | failing check / observed error |
|---|---|---|---|
| A | 4 × 40 = 160 | 2 | round 0: 2 × `validation_400` → `exit 1`, score 67 |
| B (diagnostic check code) | 4 × 40 = 160 | 3 | `validation_400` on 50561 → `STATUS 404`; on 50522 → `STATUS 403 BODY Not authorized`; one `sum_endpoint` → `exit 1` |

Deterministic kernel-behaviour probe (no load needed): with a server bound to
`127.0.0.1:P` (responds 403), `server.listen(P)` on the wildcard address **succeeded** and
`fetch('http://127.0.0.1:P/')` returned **403** from the pre-existing listener; the same
`listen(P, '127.0.0.1')` returned **EADDRINUSE**. This is the exact collision state.
`lsof`/`curl` confirmed 50522 → `403 Not authorized` and 50561 → `404` empty.

## 3. Fix

**`packages/shall-benchmarks/src/fixtures.js`** — `node-rest-api` `sum_endpoint` and
`validation_400` checks:

```diff
- server.listen(0, async () => {
+ server.listen(0, '127.0.0.1', async () => {
```

Explicit loopback binding makes the ephemeral port allocation conflict-checked against the
same `127.0.0.1` address the check connects to, so the kernel cannot hand out a port whose
IPv4 loopback traffic belongs to another listener. The check assertion/score semantics are
unchanged (`score = round(passed / fixture.checks.length * 100)`); no timeout, skip, retry
or expected-value was relaxed. While there, the two `catch` blocks now `console.error(e)`
(only included in the check's `error` string when it fails) — the previous `exit 1` alone
made the earlier flake hard to diagnose. No other benchmark check opens a port.

**`packages/shall-benchmarks/test/benchmarks.test.js`** — new test
`node REST checks bind 127.0.0.1 so an ephemeral port cannot alias a foreign listener`
(+ `node:http` import): asserts both listening checks bind `127.0.0.1`, then deterministically
reproduces the collision mode (foreign 127.0.0.1 listener; wildcard listener on the same
port — where the platform permits it, the 127.0.0.1 fetch is routed to the foreign 403;
on Linux the wildcard bind is `EADDRINUSE` and that branch is skipped) and asserts an
explicit `127.0.0.1` bind of the foreign-owned port is refused. Against the un-fixed
fixture source the test fails with `sum_endpoint must bind loopback explicitly`
(exit 1); against the fix it passes.

## 4. Verification (after fix)

| Command | Result |
|---|---|
| `node --test packages/shall-benchmarks/test/*.test.js` ×10 sequential | 10/10 exit 0 · 12 tests / 12 pass / 0 fail each |
| loaded stress: 40 concurrent `runFixture`, 20 rounds = **800 runs**, 24 CPU hogs | **0 failures** (pre-fix rate was 2–3 failures per 160 runs) |
| `node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js` run 1 | exit 0 · **2371 tests / 2331 pass / 0 fail / 40 skipped** · 91.9 s; benchmark E2E 297.6 ms |
| `node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js` run 2 | exit 0 · **2371 tests / 2331 pass / 0 fail / 40 skipped** · 68.4 s; benchmark E2E 301.2 ms |

Full-suite runs also mutate the tracked evidence file
`reports/evidence/v64-app-bundle-updater-2026-12-22.json` (pre-existing test side effect);
it was restored with `git checkout --` and is **not** part of this change.

## 5. Limits / residual risk

- The collision is macOS/BSD socket semantics (wildcard `::` may share a port with a
  `127.0.0.1` listener); Linux rejects that wildcard bind, so CI/Linux was never expected
  to reproduce it. The regression test covers both platform outcomes.
- Reproduction depends on a pre-existing local IPv4 loopback listener at the port the
  wildcard allocator returns (here the host's long-running DBeaver server at 50522 /
  50561). The deterministic test reconstructs that condition without DBeaver.
- Only the benchmark-owned `node-rest-api` check listeners were changed. The other Node
  fixtures do not open a port; Go checks use `httptest.NewServer` (127.0.0.1) and the
  Python HTTP check uses the model's `create_server()` (model-chosen bind host) — neither
  is responsible for the observed Node 67/100 and neither was modified.
- The 15 s per-check timeout and `runCheck`'s timeout/kill path were inspected and found
  irrelevant to this flake (no timeout result was ever observed); left unchanged.
- No product runtime/app files, dependencies, locks, migrations or committed evidence
  JSON were changed. Nothing merged/pushed/rebased; no server left running.
