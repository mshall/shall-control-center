# V7.1 P0-07 — TTL-safe live host facts cache (SW-391)

**Status:** **BUILT · FIXTURE_TESTED — pure collector only, NOT WIRED.**
**Task:** `SW-391 / P0-07` · **Branch:** `swarm/v7-p007-live-host-facts-collector` · **Base:** `df860e81`
**Worktree:** `.worktrees/worker-391-live-host-facts` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0, darwin arm64
**Evidence:** `node --test apps/local-runtime/test/v7-p007-live-host-facts-cache.test.js` — **18 tests / 18 pass / 0 fail / 0 skipped**

**Directive anchors read:** SW-373 independent evidence `docs/implementation/workstreams/v7-p007-readiness-independent.md` §3 F1 / §4.1 and `reports/evidence/v7-p007-readiness-independent-2026-12-23.json` finding F1; `apps/local-runtime/src/app.js` (`v7LiveHostFacts`, lines 6714–6734; readiness host observation, lines 7495–7503); `apps/local-runtime/src/v7Runtime.js` (`resolveFacts`, `evaluateHardware`); `apps/local-runtime/src/hostResourceFacts.js` (`probeHostResourceFacts`, `createHostResourceFacts`); `packages/shall-product/src/executionReadiness.js` (`hostObservationFromHardwareReport`, `observationFreshness`); `apps/local-runtime/test/v64-host-resource-facts.test.js` fixtures.

## 1. Scope — three NEW files only

| File | Change |
|---|---|
| `apps/local-runtime/src/liveHostFactsCache.js` | **NEW** — pure, dependency-injected TTL-safe host-facts collector |
| `apps/local-runtime/test/v7-p007-live-host-facts-cache.test.js` | **NEW** — 18 deterministic `node:test` tests (fake clock, fake statfs, fake runner) |
| `docs/implementation/workstreams/v7-p007-live-host-facts-cache.md` | **NEW** — this handoff |

**No existing file was modified.** No `app.js` edit (owned by w381), no `v7Runtime.js` / readiness / UI / package / script / dependency / migration edit. No runtime wiring claim: the collector is not yet called by any production code path.

## 2. Finding F1 being addressed (source of truth: w373)

SW-373 F1 (HIGH): `app.js` lines 6715–6734 build `v7LiveHostFacts` with an **IIFE**: `sampleResources()` + `createHostResourceFacts()` run once and the result is stored as a **plain object**. `v7Runtime.resolveFacts()` returns that object on every `evaluateHardware()`; the `createHostResourceFacts()` TTL never applies. The readiness collector then passes `{ observedAt: nowIso }` to `hostObservationFromHardwareReport(report, ...)` (line 7498), so boot values are reported with `observedAt === evaluatedAt`, `ageMs: 0`, `stale: false`.

The w373 reproduced case: after changing only `node:fs.statfsSync` and waiting 5.3 s (> the 5 s probe TTL), `/api/v1/v7/hardware` and `/api/v1/v7/readiness` still returned the boot disk values; only a restart re-sampled.

**This collector changes only the sampling/freshness primitive.** It does not itself fix `app.js` or the readiness `observedAt` stamp — see §5 for the required integration steps.

## 3. Public API (`apps/local-runtime/src/liveHostFactsCache.js`)

```js
import {
  createLiveHostFactsCache,
  normalizeLiveHostFactsTtlMs,
  LIVE_HOST_FACTS_DEFAULT_TTL_MS, // 5000
  LIVE_HOST_FACTS_MIN_TTL_MS,     // 100
  LIVE_HOST_FACTS_MAX_TTL_MS,     // 60000
  LIVE_HOST_FACTS_STATUS,         // { FRESH:'fresh', STALE:'stale', UNKNOWN:'unknown' }
} from './liveHostFactsCache.js';

const cache = createLiveHostFactsCache({
  probe,       // required: () => facts | Promise<facts> | envelope (see 3.2)
  now,         // required: () => epoch ms | Date  (injected; no ambient clock fallback)
  ttlMs,       // optional: bounded by normalizeLiveHostFactsTtlMs (default 5000)
});

const snapshot = cache.read(); // snapshot object for a sync probe; Promise<snapshot> for an async probe
cache.peek();                  // snapshot from cache only — NEVER calls probe
cache.ttlMs;                   // the bounded TTL actually in force
cache.probeCount;              // number of probe invocations (successes + failures)
```

- `createLiveHostFactsCache` **throws `TypeError`** when `probe` or `now` is missing/not a function. There is no `Date.now` / filesystem fallback in this module (asserted by test: source scan + `Date.now` patched to throw during reads).
- `read()` **never throws**. Probe throws/rejections, invalid probe results and clock failures become snapshots with `error` set.
- `read()` mirrors the probe: a sync probe returns a frozen snapshot **synchronously**; a thenable probe returns a **Promise** of that snapshot.
- `ttlMs` is normalised once at creation: invalid values (`undefined`, non-number, `NaN`, `±Infinity`, `0`, negative) → **default 5000**; valid numbers are floored and clamped to **[100, 60000]**. A TTL of `0` does **not** disable caching.

### 3.1 Snapshot shape (frozen)

| Field | Meaning |
|---|---|
| `status` | `'fresh'` (sample age `< ttlMs`), `'stale'` (last sample is expired or unverifiable), `'unknown'` (never sampled) |
| `fresh` | `status === 'fresh'` — the ONLY truthful "current" signal |
| `stale` | `status === 'stale'` (last known facts exist but are not fresh) |
| `facts` | frozen deep copy of the last good facts; `{}` for `unknown`. Probe metadata (`sampledAt`, `observedAt`, `limitations`, `error`, `ok`, `platform`, `facts`) is **not** copied into `facts` |
| `observedAt` | ISO string of the **actual** sample time reported by the probe (`sampledAt` / `observedAt` / envelope) — never overwritten with the read clock |
| `observedAtMs` | same as epoch ms, or `null` |
| `ageMs` | `readClock - observedAt` (true age, `0` for a just-taken sample); `null` when unknown/unverifiable (no sample, clock unavailable, clock rollback) |
| `error` | `null` when fresh; probe/clock error message otherwise (clipped, includes error name/message/code) |
| `source` | `'probe'` (this read ran the probe), `'cache'` (returned retained sample), `'none'` (no facts) |
| `limitations` | string[] reported by the probe (exposed separately; not part of facts) |

**Staleness contract:** `fresh` is true only when a real sample exists, its `observedAt` is not in the future, the clock is readable, `ageMs >= 0`, and `ageMs < ttlMs`. Every failure path returns `fresh: false`; a failed refresh keeps the last `observedAt`/`facts` and reports the real (growing) `ageMs` — old values are never stamped with the current time.

### 3.2 Probe contract

`probe()` is called with no arguments. It may return synchronously or a Promise. Accepted results:

1. **Flat facts** carrying their own sample time (what `probeHostResourceFacts()` / `sampleResources()` return): `{ sampledAt: '<ISO>', thermal, cpuCount, diskFreeBytes, ... }` — `sampledAt` or `observedAt` (ISO string, epoch ms, or `Date`).
2. **Envelope**: `{ facts: { ... }, observedAt: <ISO|ms|Date>, limitations?: [] }` (also accepts `sampledAt`).
3. If no sample time is supplied, the collector uses the injected clock reading captured **at refresh start** (a slow sync probe therefore shows a real non-zero age).

Rejected (→ stale/unknown, never fresh): non-object/`null`; empty facts or only null/undefined values; `ok: false` (error/limitations surfaced); invalid `facts`; unparsable `observedAt`; `observedAt` in the future relative to the read clock; a sample whose `observedAt` is already ≥ TTL old (reported `stale` with `source:'probe'`); clock unreadable. Facts are deep-cloned and frozen, so the probe's input object cannot mutate the cache and callers cannot mutate the cache.

### 3.3 Freshness / failure behaviour (summary)

| Situation | `status` | `observedAt` | `ageMs` | `error` |
|---|---|---|---|---|
| first read succeeds | `fresh` | probe's real sample time | read clock − observedAt | `null` |
| read while `age < ttlMs` | `fresh` | **original** sample time | real age (not 0) | `null` |
| read at exact `age === ttlMs` | probes, success → `fresh` | new actual sample time | new real age | `null` |
| refresh fails, previous sample exists | `stale` | **last** sample time | real age | probe error |
| refresh fails, never sampled | `unknown` | `null` | `null` | probe error |
| clock unreadable, cached sample exists | `stale` | last sample time | `null` | clock error |
| clock unreadable, no sample | `unknown` | `null` | `null` | clock error |

Failures are **not negatively cached**: once stale, the next `read()` tries the probe again. `peek()` never probes.

### 3.4 Single-flight

An async/thenable probe keeps one shared in-flight Promise. Concurrent `read()` calls during a cold start or during an expired refresh return the **same** Promise and the probe runs **once**; all waiters receive the same settled snapshot. On settlement (success or rejection) the slot is released, so the next expired read can probe again. (A sync probe cannot overlap in single-threaded JS; single-flight is meaningful for thenable probes.)

## 4. What the 18 tests prove (all deterministic, no live OS)

| Requirement | Test evidence |
|---|---|
| TTL bounds / invalid TTL | `normalizeLiveHostFactsTtlMs` default for 12 invalid inputs, clamp at 100 / 60 000, exposed `cache.ttlMs`; required `probe`/`now` throw |
| Pure DI, no ambient clock/IO | source has no `node:` imports / `import`, no `Date.now` / `performance.now` / timers / `process.`; `Date.now` replaced with a thrower and reads still succeed via injected clock |
| Initial `observedAt` = actual sampled time, age true | probe reports `sampledAt = T0−400`, read clock `T0` → `ageMs: 400`; probe without timestamp uses sample-start clock; slow probe advances clock → `ageMs: 25`; ms/Date timestamps accepted |
| TTL boundary / cached original `observedAt` | `t=999` cached (`source:'cache'`, same `observedAt`, `ageMs 999`); `t=1000` exactly → probe again (`source:'probe'`, new `observedAt`) |
| changed statfs value refreshed after TTL | uses the **real** `probeHostResourceFacts()` with a fake `runner` and injected `statfs`: at `t=4999` still old disk bytes; at `t=5000` new `diskFreeBytes` (50 000×4096), new `observedAt` = `T0+5000`, thermal/cpuCount intact |
| failure → stale with error + last `observedAt`, never fresh | after TTL a throwing probe: `status:'stale'`, `fresh:false`, same facts, `observedAt` original, `ageMs:1500`, error contains message; next failed read `ageMs:2500`, `observedAt` ≠ now; later success recovers with new `observedAt` |
| failure with no prior sample → unknown | `status:'unknown'`, `facts:{}`, `observedAt:null`, `ageMs:null`, `fresh:false`, error set |
| unusable probes never fresh | `{}`, only-null facts, `ok:false`, invalid `observedAt`, future `observedAt`, `null`, invalid `facts` all → unknown with error |
| probe sample older than TTL | `source:'probe'`, `status:'stale'`, `fresh:false`, `ageMs:5000` |
| concurrent refresh single-flight | async gates: cold start 2 reads → 1 probe & identical Promise; 3 expired reads → 1 probe, same snapshot (`observedAt T0+1000`, `ageMs 0`); slot released → next probe runs |
| async rejection | shared rejecting probe → both waiters get stale with error, `probeCount` 2, next read probes again and recovers |
| envelope + immutability | `{facts, observedAt, limitations}` accepted; `observedAt T0−25` → `ageMs 25`; snapshot/facts/nested frozen; probe input mutation does not leak |
| `peek()` | unknown before any probe (`calls 0`), fresh at 500 ms with original `observedAt`, stale at 5000 ms, never calls probe; `read()` afterward refreshes |
| clock failure / rollback | unreadable clock → unknown (probe not run), then fresh after recovery, then stale with `ageMs:null` and original `observedAt`; rollback → not fresh, probe attempted, failure → stale + `ageMs:null` |

**Verification commands (run in the worktree):**

```bash
node --test --test-reporter=spec apps/local-runtime/test/v7-p007-live-host-facts-cache.test.js
# tests 18 · pass 18 · fail 0 · skipped 0

node --test apps/local-runtime/test/v64-host-resource-facts.test.js
# tests 15 · pass 15 · fail 0 · skipped 0

npm test --workspace @shall/local-runtime
# tests 1877 · pass 1817 · fail 0 · skipped 60 (includes the 18 new tests)

npm test                                                                 # all workspaces: exit 0
# same local-runtime totals; remote-relay 26/26; other workspace blocks passed

npm run secret-scan
# secret scan passed: 1699 tracked text files, 0 findings (current tree only)
```

The full workspace run rewrote the unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored with `git checkout --` and is not part of this change.

## 5. Integration steps to replace the app boot IIFE — NOT DONE HERE

**Owner of `app.js` (w381) must make these edits; this branch does not touch `app.js`.** The collector is not referenced by production code yet, so there is **no runtime claim**.

1. **Import** `createLiveHostFactsCache` (and optionally `LIVE_HOST_FACTS_DEFAULT_TTL_MS`) in `apps/local-runtime/src/app.js`.
2. **Replace the IIFE** at `app.js:6715–6734` with a cached `probe` that performs the same composition, and pass the app clock in. Keep the existing `v7HostResourceFacts` test seam: if it is a function, use it directly; otherwise use the cached collector. **Disable the inner `createHostResourceFacts()` cache with `ttlMs: 0` and give it the injected clock** — otherwise its own 5 s cache (on the ambient clock) can shadow the outer TTL and refresh will not run at the outer boundary.

```js
import {
  createLiveHostFactsCache,
  LIVE_HOST_FACTS_DEFAULT_TTL_MS,
} from './liveHostFactsCache.js';

// app.js ~6714 (replaces 6715–6734)
const v7BaseHostFacts = createHostResourceFacts({ ttlMs: 0, now: v7NowFn });
const v7HostFactsCache = createLiveHostFactsCache({
  now: v7NowFn,
  ttlMs: LIVE_HOST_FACTS_DEFAULT_TTL_MS,
  probe: () => {
    const sample = sampleResources({ now: v7NowFn });
    const probed = v7BaseHostFacts({ sample });
    let cpuModel = null;
    try { cpuModel = osCpus?.()?.[0]?.model ?? null; } catch { cpuModel = null; }
    return {
      ...sample,
      ...probed,
      host: {
        ...(probed.host ?? sample.host ?? {}),
        ...(cpuModel ? { cpuModel } : {}),
        os: `${process.platform} ${process.arch}`,
      },
    };
  },
});
let v7LastHostFactsSnapshot = null;
const v7CachedHostFacts = () => {
  v7LastHostFactsSnapshot = v7HostFactsCache.read(); // sync probe → snapshot
  return v7LastHostFactsSnapshot.facts;
};
const v7LiveHostFacts = typeof v7HostResourceFacts === 'function'
  ? v7HostResourceFacts
  : v7CachedHostFacts;
```

   The composed result carries `sampledAt` from `sampleResources()` (the **earliest** real sampling moment in the composite; `createHostResourceFacts()` strips the later probe `sampledAt` from its own return), so `observedAt` is conservative — never fresher than the oldest included fact. `v7LiveHostFacts` must stay a **function** passed as `hostFacts:` to `createV7Runtime` (line ~6745) so `resolveFacts()` calls it per `evaluateHardware()`; a stored object re-introduces F1.
3. **Readiness must stop stamping `nowIso`.** At `app.js:7497–7502`, after `const report = v7Runtime.evaluateHardware()`, use the snapshot captured by the hostFacts read during that evaluation:

```js
const snapshot = v7LastHostFactsSnapshot;           // set inside v7CachedHostFacts()
const observedAt = snapshot?.observedAt ?? null;    // NEVER nowIso for cached facts
const host = hostObservationFromHardwareReport(report, { observedAt });
if (host && snapshot?.fresh === true) {
  observations.host = host;
  sources.push({ id: 'host', basis: 'v7Runtime.evaluateHardware() hardware report',
    observedAt });
} else {
  fail('host', snapshot?.error ? new Error(snapshot.error) : null);
}
```

   - `hostObservationFromHardwareReport(report, { observedAt })` accepts the real timestamp; if it is older than the readiness policy `maxObservationAgeMs` (5 min), `observationFreshness` (`packages/shall-product/src/executionReadiness.js:286–308`) marks it `observation_stale` → the hostPressure check is not fresh.
   - `snapshot.fresh !== true` should not be presented as fresh host evidence even when its age is still below the generic 5-minute readiness limit: route it through the existing `fail('host', ...)` path (hostPressure becomes Unknown/unobserved) as sketched. The exact readiness presentation is a wiring decision for the app owner.
4. **`/api/v1/v7/hardware` honest time.** `evaluateHardware()` currently reports `evaluatedAt` (`nowMs` at evaluation) and does not expose a sample time; `hostObservationFromHardwareReport` falls back to `report.evaluatedAt`, i.e. evaluation time. To surface the true `observedAt` in the hardware report, pass the snapshot timestamp into the report context (e.g. add `hostObservedAt`/freshness to the runtime context from the same read) — a `v7Runtime.js` change, not in this scope. Do not use `nowIso` as a substitute.
5. **Admission gate.** `evaluateHardware()` already calls `resolveFacts()` on every evaluation (the hardware admission gate path uses it), so making `hostFacts` a function that reads the cache is what makes the gate pick up a refreshed sample after TTL. No collector change is needed there.
6. **Acceptance check for the wiring** (must be run after integration, none run here): reproduce the w373 F1 probe — patch only `node:fs.statfsSync` after boot, wait > TTL, assert `GET /api/v1/v7/hardware` and `/api/v1/v7/readiness` return the new disk bytes, `observedAt` equals the real resample time (not `evaluatedAt`), then with a failing probe assert stale/unknown + last `observedAt` is retained and readiness does not claim fresh. Existing `v7-p007-readiness-independent` suite + `v64-host-resource-facts` + app tests should be re-run by the integrator.

> **Note:** Integration changes in `app.js` (w381 file), `v7Runtime.js` (report timestamp exposure) and readiness evidence logic are **not** part of this branch. This document only specifies them.

## 6. Verification, limits, NOT done

- **Verification (this branch):** new test file 18/18 pass; existing `v64-host-resource-facts.test.js` 15/15 pass; `npm test --workspace @shall/local-runtime` 1877 tests / 1817 pass / 0 fail / 60 skipped; root `npm test` exit 0 (all workspace blocks); `npm run secret-scan` passed 1699 tracked text files, 0 findings. The full run's rewrite of `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was restored (not part of this change).
- **Pure/FIXTURE_TESTED only.** No live OS sampling in the new tests: the "changed statfs" test drives the **real** `probeHostResourceFacts()` logic with an injected fake runner and an injected statfs function; all clocks are fake. No network, database, HTTP, scheduler, UI or provider call.
- **Not wired:** no production code calls this module. No change to `app.js`, `v7Runtime.js`, readiness, UI, settings, package exports, scripts or dependencies. No evidence claim about readiness/hardware output on a live app.
- **Sync vs async:** the app's probe (`sampleResources` + `probeHostResourceFacts`) is synchronous, so `read()` returns a snapshot object there. Single-flight is implemented for thenable probes (unit-tested with deferreds); a sync probe cannot overlap in one JS turn.
- **In-process only:** single-flight covers concurrent reads in one collector instance/process; it is not a cross-process lock. Cache is memory-only (reset on restart; not persistent).
- **TTL semantics:** per-instance TTL measured from the sample's own `observedAt`; failed refreshes retry on every subsequent read (no negative cache/backoff); `peek()` never refreshes. TTL is bounded [100 ms, 60 s]; invalid TTL falls back to 5 s. A sample whose own `observedAt` is old is reported stale even right after a probe.
- **Clock:** the injected clock is authoritative; a future `observedAt` is rejected, a clock rollback is not served fresh, and an unreadable clock yields `stale`/`unknown` with `ageMs:null` (never 0). Clock-skew prevention beyond that and timezone handling are out of scope.
- **Facts:** assumed JSON-like values; deep-cloned/frozen. Probe metadata is stripped from `facts`; `limitations` are exposed on the snapshot. No claim that the probe itself is cheap/accurate — that remains `hostResourceFacts`/`sampleResources`.
- **Not addressed:** F2–F5 from w373; readiness evidence rendering; exposing observedAt on `/v7/hardware`; integration tests for the actual app (see §5 steps 3–6).
