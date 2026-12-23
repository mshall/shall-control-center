// V7.1 P0-07 / SW-391 — deterministic tests for the pure TTL-safe live host
// facts cache. Everything is injected: fake clock, fake statfs, fake runner.
// No live OS sampling, no network, no database, no filesystem writes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  LIVE_HOST_FACTS_DEFAULT_TTL_MS,
  LIVE_HOST_FACTS_MAX_TTL_MS,
  LIVE_HOST_FACTS_MIN_TTL_MS,
  LIVE_HOST_FACTS_STATUS,
  createLiveHostFactsCache,
  normalizeLiveHostFactsTtlMs,
} from '../src/liveHostFactsCache.js';
import { probeHostResourceFacts } from '../src/hostResourceFacts.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const MODULE_PATH = join(HERE, '..', 'src', 'liveHostFactsCache.js');
const SOURCE = readFileSync(MODULE_PATH, 'utf8');

const T0 = 1_700_000_000_000;

function iso(ms) {
  return new Date(ms).toISOString();
}

function makeClock(start = T0) {
  const state = { value: start };
  return {
    now: () => state.value,
    set: (value) => { state.value = value; },
    advance: (ms) => { state.value += ms; },
    get value() { return state.value; },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// Shapes the real probeHostResourceFacts() parsers accept (same as the V6.4
// host resource facts fixtures) — used only to drive the injected runner.
const PMSET_AC_CHARGING = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=123456789)\t42%; charging; 0:58 remaining present: true";
const PROCESS_INFO_NOMINAL = JSON.stringify({ thermalState: 0, lowPowerModeEnabled: false });
const SYSCTL_OK = [
  '18',
  '68719476736',
  '{ 8.02 10.98 11.74 }',
  'total = 9216.00M  used = 7693.19M  free = 1522.81M  (encrypted)',
  '1',
].join('\n');

function fixedRunner() {
  const outputs = {
    '/usr/bin/pmset': PMSET_AC_CHARGING,
    '/usr/bin/osascript': PROCESS_INFO_NOMINAL,
    '/usr/sbin/sysctl': SYSCTL_OK,
  };
  return (file) => {
    const output = outputs[file];
    if (output === undefined) {
      throw Object.assign(new Error(`unexpected probe executable: ${file}`), { code: 'ENOENT' });
    }
    return output;
  };
}

// ---------------------------------------------------------------------------
// TTL bounds and dependency injection
// ---------------------------------------------------------------------------

test('normalizeLiveHostFactsTtlMs: invalid values fall back to the default, valid values clamp to [min, max]', () => {
  for (const bad of [undefined, null, NaN, Infinity, -Infinity, 0, -1, -5000, '5000', {}, []]) {
    assert.equal(normalizeLiveHostFactsTtlMs(bad), LIVE_HOST_FACTS_DEFAULT_TTL_MS, `bad=${String(bad)}`);
  }
  assert.equal(normalizeLiveHostFactsTtlMs(1), LIVE_HOST_FACTS_MIN_TTL_MS);
  assert.equal(normalizeLiveHostFactsTtlMs(99.9), LIVE_HOST_FACTS_MIN_TTL_MS);
  assert.equal(normalizeLiveHostFactsTtlMs(100), 100);
  assert.equal(normalizeLiveHostFactsTtlMs(2500.9), 2500);
  assert.equal(normalizeLiveHostFactsTtlMs(60_000), 60_000);
  assert.equal(normalizeLiveHostFactsTtlMs(999_999_999), LIVE_HOST_FACTS_MAX_TTL_MS);
  assert.equal(normalizeLiveHostFactsTtlMs(LIVE_HOST_FACTS_DEFAULT_TTL_MS), LIVE_HOST_FACTS_DEFAULT_TTL_MS);
  assert.ok(LIVE_HOST_FACTS_MIN_TTL_MS < LIVE_HOST_FACTS_DEFAULT_TTL_MS);
  assert.ok(LIVE_HOST_FACTS_DEFAULT_TTL_MS < LIVE_HOST_FACTS_MAX_TTL_MS);
});

test('createLiveHostFactsCache: probe and clock are required, and the bounded TTL actually in force is exposed', () => {
  const clock = makeClock();
  const probe = () => ({ sampledAt: iso(clock.value), thermal: 'nominal' });

  assert.throws(() => createLiveHostFactsCache({ now: clock.now }), /probe/);
  assert.throws(() => createLiveHostFactsCache({ probe }), /now\(\)/);
  assert.throws(() => createLiveHostFactsCache(), /probe/);

  assert.equal(createLiveHostFactsCache({ probe, now: clock.now, ttlMs: -10 }).ttlMs, LIVE_HOST_FACTS_DEFAULT_TTL_MS);
  assert.equal(createLiveHostFactsCache({ probe, now: clock.now, ttlMs: 1 }).ttlMs, LIVE_HOST_FACTS_MIN_TTL_MS);
  assert.equal(createLiveHostFactsCache({ probe, now: clock.now, ttlMs: 10 ** 9 }).ttlMs, LIVE_HOST_FACTS_MAX_TTL_MS);
  assert.equal(createLiveHostFactsCache({ probe, now: clock.now, ttlMs: NaN }).ttlMs, LIVE_HOST_FACTS_DEFAULT_TTL_MS);
  assert.equal(createLiveHostFactsCache({ probe, now: clock.now, ttlMs: 2500 }).ttlMs, 2500);
  assert.equal(createLiveHostFactsCache({ probe, now: clock.now }).ttlMs, LIVE_HOST_FACTS_DEFAULT_TTL_MS);
});

test('module is pure: no ambient clock use and no imports/IO; injected clock drives every read', () => {
  assert.doesNotMatch(SOURCE, /from\s+['"]node:/);
  assert.doesNotMatch(SOURCE, /^\s*import\s/m);
  assert.doesNotMatch(SOURCE, /\bDate\.now\b/);
  assert.doesNotMatch(SOURCE, /\bperformance\.now\b/);
  assert.doesNotMatch(SOURCE, /\b(Math\.random|setTimeout|setInterval|process\.)\b/);

  const clock = makeClock();
  const cache = createLiveHostFactsCache({
    ttlMs: 1000,
    now: clock.now,
    probe: () => ({ sampledAt: iso(clock.value), thermal: 'nominal', cpuCount: 4 }),
  });
  const originalDateNow = Date.now;
  Date.now = () => { throw new Error('ambient Date.now was called'); };
  try {
    const first = cache.read();
    assert.equal(first.fresh, true);
    clock.advance(500);
    const second = cache.read();
    assert.equal(second.fresh, true);
    assert.equal(second.source, 'cache');
    assert.equal(second.ageMs, 500);
    clock.set(T0 + 1000);
    const third = cache.read();
    assert.equal(third.fresh, true);
    assert.equal(third.source, 'probe');
    assert.equal(third.ageMs, 0);
  } finally {
    Date.now = originalDateNow;
  }
});

// ---------------------------------------------------------------------------
// observedAt truthfulness
// ---------------------------------------------------------------------------

test('initial sample: observedAt is the probe-provided sample time, not the read time, and ageMs is truthful', () => {
  const clock = makeClock(T0);
  let calls = 0;
  const cache = createLiveHostFactsCache({
    now: clock.now,
    ttlMs: 5000,
    probe: () => {
      calls += 1;
      return { sampledAt: iso(T0 - 400), thermal: 'fair', cpuCount: 18 };
    },
  });

  const snap = cache.read();
  assert.equal(calls, 1);
  assert.equal(snap.status, LIVE_HOST_FACTS_STATUS.FRESH);
  assert.equal(snap.fresh, true);
  assert.equal(snap.stale, false);
  assert.equal(snap.observedAt, iso(T0 - 400));
  assert.equal(snap.observedAtMs, T0 - 400);
  assert.equal(snap.ageMs, 400, 'age is read-clock minus actual sample time, never pinned to 0');
  assert.equal(snap.error, null);
  assert.equal(snap.source, 'probe');
  assert.equal(snap.facts.thermal, 'fair');
  assert.equal(snap.facts.cpuCount, 18);
  assert.equal(snap.facts.sampledAt, undefined, 'probe metadata is not copied into facts');
  assert.equal(snap.facts.platform, undefined);
});

test('initial sample without a probe timestamp uses the injected clock reading captured at sample start', () => {
  const clock = makeClock(T0);
  const cache = createLiveHostFactsCache({
    now: clock.now,
    probe: () => {
      clock.advance(25); // simulate probe duration
      return { thermal: 'nominal' };
    },
  });
  const snap = cache.read();
  assert.equal(snap.observedAt, iso(T0));
  assert.equal(snap.observedAtMs, T0);
  assert.equal(snap.ageMs, 25);
  assert.equal(snap.fresh, true);
});

test('probe timestamps are accepted as epoch ms and Date values too', () => {
  const clock = makeClock(T0);
  const msCache = createLiveHostFactsCache({
    now: clock.now,
    probe: () => ({ sampledAt: T0 - 10, thermal: 'nominal' }),
  });
  assert.equal(msCache.read().observedAt, iso(T0 - 10));
  assert.equal(msCache.read().ageMs, 10);

  const dateCache = createLiveHostFactsCache({
    now: clock.now,
    probe: () => ({ sampledAt: new Date(T0 - 20), thermal: 'nominal' }),
  });
  assert.equal(dateCache.read().observedAt, iso(T0 - 20));
  assert.equal(dateCache.read().ageMs, 20);
});

// ---------------------------------------------------------------------------
// TTL behaviour
// ---------------------------------------------------------------------------

test('TTL: within TTL the cached sample keeps its original observedAt and true age; the exact boundary refreshes', () => {
  const clock = makeClock(T0);
  let calls = 0;
  const cache = createLiveHostFactsCache({
    ttlMs: 1000,
    now: clock.now,
    probe: () => {
      calls += 1;
      return { sampledAt: iso(clock.value), thermal: `s${calls}` };
    },
  });

  const first = cache.read();
  assert.equal(calls, 1);
  assert.equal(first.observedAt, iso(T0));
  assert.equal(first.source, 'probe');

  clock.set(T0 + 400);
  const mid = cache.read();
  assert.equal(calls, 1, 'no probe inside TTL');
  assert.equal(mid.source, 'cache');
  assert.equal(mid.fresh, true);
  assert.equal(mid.observedAt, first.observedAt, 'original observedAt is preserved');
  assert.equal(mid.ageMs, 400, 'age reflects the original sample time');
  assert.equal(mid.facts.thermal, 's1');

  clock.set(T0 + 999);
  const last = cache.read();
  assert.equal(calls, 1);
  assert.equal(last.fresh, true);
  assert.equal(last.ageMs, 999);
  assert.equal(last.observedAt, iso(T0));

  clock.set(T0 + 1000); // age === ttlMs -> expired
  const boundary = cache.read();
  assert.equal(calls, 2, 'exact TTL boundary probes again');
  assert.equal(boundary.source, 'probe');
  assert.equal(boundary.observedAt, iso(T0 + 1000));
  assert.equal(boundary.ageMs, 0);
  assert.equal(boundary.facts.thermal, 's2');

  clock.set(T0 + 1500);
  const afterBoundary = cache.read();
  assert.equal(calls, 2);
  assert.equal(afterBoundary.observedAt, iso(T0 + 1000));
  assert.equal(afterBoundary.ageMs, 500);
});

test('after TTL the real probeHostResourceFacts() re-samples and picks up a changed statfs value', () => {
  const clock = makeClock(T0);
  const runner = fixedRunner();
  let disk = { bsize: 4096, blocks: 1_000_000, bavail: 100_000, bfree: 100_000 };
  let probeCalls = 0;
  const cache = createLiveHostFactsCache({
    ttlMs: 5000,
    now: clock.now,
    probe: () => {
      probeCalls += 1;
      return probeHostResourceFacts({
        runner,
        statfs: () => disk,
        platform: 'darwin',
        now: clock.now,
        diskPath: '/fake/disk',
      });
    },
  });

  const before = cache.read();
  assert.equal(probeCalls, 1);
  assert.equal(before.fresh, true);
  assert.equal(before.observedAt, iso(T0));
  assert.equal(before.facts.diskFreeBytes, 100_000 * 4096);
  assert.equal(before.facts.diskTotalBytes, 1_000_000 * 4096);
  assert.equal(before.facts.thermal, 'nominal');
  assert.equal(before.facts.cpuCount, 18);
  assert.equal(before.facts.platform, undefined);

  disk = { ...disk, bavail: 50_000, bfree: 50_000 };
  clock.set(T0 + 4999);
  const cached = cache.read();
  assert.equal(probeCalls, 1, 'statfs change inside TTL must NOT be observed yet');
  assert.equal(cached.fresh, true);
  assert.equal(cached.facts.diskFreeBytes, 100_000 * 4096, 'still the earlier sample inside TTL');
  assert.equal(cached.observedAt, iso(T0));
  assert.equal(cached.ageMs, 4999);

  clock.set(T0 + 5000);
  const refreshed = cache.read();
  assert.equal(probeCalls, 2, 'the probe really ran again at TTL expiry');
  assert.equal(refreshed.source, 'probe');
  assert.equal(refreshed.fresh, true);
  assert.equal(refreshed.facts.diskFreeBytes, 50_000 * 4096);
  assert.equal(refreshed.facts.diskTotalBytes, 1_000_000 * 4096);
  assert.equal(refreshed.observedAt, iso(T0 + 5000), 'observedAt moved to the new real sample time');
  assert.equal(refreshed.ageMs, 0);
  assert.equal(refreshed.facts.thermal, 'nominal');
});

// ---------------------------------------------------------------------------
// Failure: stale/unknown, never fresh
// ---------------------------------------------------------------------------

test('probe failure after TTL returns stale with error, last observedAt and true age — never fresh', () => {
  const clock = makeClock(T0);
  let mode = 'ok';
  let calls = 0;
  const cache = createLiveHostFactsCache({
    ttlMs: 1000,
    now: clock.now,
    probe: () => {
      calls += 1;
      if (mode === 'throw') throw Object.assign(new Error('statfs exploded'), { code: 'EIO' });
      return { sampledAt: iso(clock.value), thermal: mode === 'ok' ? 'nominal' : 'fair', diskFreeBytes: calls };
    },
  });

  const first = cache.read();
  assert.equal(first.fresh, true);
  assert.equal(first.facts.thermal, 'nominal');

  mode = 'throw';
  clock.set(T0 + 1500);
  const failed = cache.read();
  assert.equal(calls, 2);
  assert.equal(failed.status, LIVE_HOST_FACTS_STATUS.STALE);
  assert.equal(failed.fresh, false, 'a failed probe is NEVER fresh');
  assert.equal(failed.stale, true);
  assert.equal(failed.observedAt, iso(T0), 'last real observedAt is preserved');
  assert.equal(failed.observedAtMs, T0);
  assert.equal(failed.ageMs, 1500);
  assert.match(failed.error, /statfs exploded/);
  assert.equal(failed.source, 'cache');
  assert.deepEqual(failed.facts, first.facts, 'last known facts are kept for fail-safe callers');

  // Repeated failure must not relabel the old sample with the current time.
  clock.set(T0 + 2500);
  const again = cache.read();
  assert.equal(calls, 3);
  assert.equal(again.stale, true);
  assert.equal(again.observedAt, iso(T0));
  assert.notEqual(again.observedAt, iso(clock.value), 'observedAt was not stamped with now');
  assert.equal(again.ageMs, 2500);
  assert.match(again.error, /statfs exploded/);

  mode = 'fair';
  clock.set(T0 + 3000);
  const recovered = cache.read();
  assert.equal(calls, 4);
  assert.equal(recovered.fresh, true);
  assert.equal(recovered.observedAt, iso(T0 + 3000));
  assert.equal(recovered.ageMs, 0);
  assert.equal(recovered.error, null);
  assert.equal(recovered.facts.thermal, 'fair');
});

test('probe failure with no prior sample is unknown: no facts, no observedAt, no fabricated fresh', () => {
  const clock = makeClock(T0);
  let calls = 0;
  const cache = createLiveHostFactsCache({
    now: clock.now,
    probe: () => { calls += 1; throw new Error('no data'); },
  });

  const snap = cache.read();
  assert.equal(calls, 1);
  assert.equal(snap.status, LIVE_HOST_FACTS_STATUS.UNKNOWN);
  assert.equal(snap.fresh, false);
  assert.equal(snap.stale, false);
  assert.deepEqual(snap.facts, {});
  assert.equal(snap.observedAt, null);
  assert.equal(snap.observedAtMs, null);
  assert.equal(snap.ageMs, null);
  assert.match(snap.error, /no data/);
  assert.equal(snap.source, 'none');
});

test('unusable probe results are failures, never fresh: empty, ok:false, invalid observedAt, future observedAt', () => {
  const clock = makeClock(T0);
  const cases = [
    [() => ({}), /no host facts/],
    [() => ({ sampledAt: iso(T0), thermal: null }), /no host facts/],
    [() => ({ ok: false, error: 'battery probe failed', thermal: 'nominal' }), /battery probe failed/],
    [() => ({ sampledAt: 'not-a-date', thermal: 'nominal' }), /invalid observedAt/],
    [() => ({ sampledAt: iso(T0 + 1), thermal: 'nominal' }), /future/],
    [() => null, /no usable host facts/],
    [() => ({ facts: 'nope' }), /invalid facts object/],
    [() => ({ facts: { thermal: null } }), /no host facts/],
  ];

  for (const [probe, pattern] of cases) {
    const cache = createLiveHostFactsCache({ now: clock.now, probe });
    const snap = cache.read();
    assert.equal(snap.status, 'unknown');
    assert.equal(snap.fresh, false);
    assert.match(snap.error, pattern);
  }
});

test('a probe sample whose own observedAt is already older than the TTL is reported stale, not fresh', () => {
  const clock = makeClock(T0);
  const cache = createLiveHostFactsCache({
    ttlMs: 1000,
    now: clock.now,
    probe: () => ({ sampledAt: iso(T0 - 5000), thermal: 'nominal' }),
  });
  const snap = cache.read();
  assert.equal(snap.source, 'probe');
  assert.equal(snap.status, 'stale');
  assert.equal(snap.fresh, false);
  assert.equal(snap.observedAt, iso(T0 - 5000));
  assert.equal(snap.ageMs, 5000);
});

// ---------------------------------------------------------------------------
// Async probes and single-flight
// ---------------------------------------------------------------------------

test('concurrent reads share one async probe (cold start and expired refresh)', async () => {
  const clock = makeClock(T0);
  let calls = 0;
  const gates = [];
  const cache = createLiveHostFactsCache({
    ttlMs: 1000,
    now: clock.now,
    probe: () => {
      calls += 1;
      const gate = deferred();
      gates.push(gate);
      return gate.promise.then((sample) => ({
        ...sample,
        sampledAt: sample.sampledAt ?? iso(clock.value),
      }));
    },
  });

  const cold1 = cache.read();
  const cold2 = cache.read();
  assert.equal(calls, 1, 'cold-start reads share the first probe');
  assert.equal(typeof cold1.then, 'function', 'an async probe makes read() return a Promise');
  assert.equal(cold1, cold2);
  gates[0].resolve({ thermal: 'nominal', cpuCount: 8 });
  const [a, b] = await Promise.all([cold1, cold2]);
  assert.equal(a.fresh, true);
  assert.equal(a.observedAt, iso(T0));
  assert.equal(a.ageMs, 0);
  assert.equal(b.fresh, true);
  assert.equal(b.observedAt, a.observedAt);
  assert.equal(calls, 1);
  assert.equal(cache.probeCount, 1);

  clock.set(T0 + 1000);
  const p1 = cache.read();
  const p2 = cache.read();
  const p3 = cache.read();
  assert.equal(calls, 2, 'three concurrent expired reads start ONE probe');
  assert.equal(p1, p2);
  assert.equal(p2, p3);
  gates[1].resolve({ thermal: 'fair', cpuCount: 8 });
  const results = await Promise.all([p1, p2, p3]);
  for (const snap of results) {
    assert.equal(snap.fresh, true);
    assert.equal(snap.observedAt, iso(T0 + 1000));
    assert.equal(snap.ageMs, 0);
    assert.equal(snap.facts.thermal, 'fair');
  }
  assert.equal(calls, 2);

  clock.set(T0 + 2500);
  const p4 = cache.read();
  assert.equal(calls, 3, 'the in-flight slot is released after settlement');
  gates[2].resolve({ thermal: 'serious' });
  const fourth = await p4;
  assert.equal(fourth.fresh, true);
  assert.equal(fourth.facts.thermal, 'serious');
  assert.equal(fourth.observedAt, iso(T0 + 2500));
  assert.equal(calls, 3);
});

test('async probe rejection becomes a stale snapshot, clears single-flight and retries later', async () => {
  const clock = makeClock(T0);
  let calls = 0;
  let rejectMode = false;
  const cache = createLiveHostFactsCache({
    ttlMs: 1000,
    now: clock.now,
    probe: () => {
      calls += 1;
      if (rejectMode) return Promise.reject(new Error('async boom'));
      return Promise.resolve({ sampledAt: iso(clock.value), thermal: 'nominal' });
    },
  });
  const first = await cache.read();
  assert.equal(first.fresh, true);
  assert.equal(calls, 1);

  rejectMode = true;
  clock.set(T0 + 1000);
  const p1 = cache.read();
  const p2 = cache.read();
  assert.equal(calls, 2, 'both waiters share the rejecting probe');
  assert.equal(p1, p2);
  const [r1, r2] = await Promise.all([p1, p2]);
  for (const snap of [r1, r2]) {
    assert.equal(snap.status, 'stale');
    assert.equal(snap.fresh, false);
    assert.equal(snap.observedAt, iso(T0));
    assert.equal(snap.ageMs, 1000);
    assert.match(snap.error, /async boom/);
  }
  assert.equal(cache.probeCount, 2);

  rejectMode = false;
  clock.set(T0 + 1200);
  const recovered = await cache.read();
  assert.equal(calls, 3, 'a rejection does not wedge the in-flight slot');
  assert.equal(recovered.fresh, true);
  assert.equal(recovered.observedAt, iso(T0 + 1200));
});

// ---------------------------------------------------------------------------
// Envelope probe, immutability, peek, clock failures
// ---------------------------------------------------------------------------

test('envelope probe {facts, observedAt} is accepted; facts are isolated copies and deeply frozen', () => {
  const clock = makeClock(T0);
  const sourceFacts = { thermal: 'nominal', cpuCount: 12, nested: { a: 1 } };
  const cache = createLiveHostFactsCache({
    ttlMs: 1000,
    now: clock.now,
    probe: () => ({ ok: true, facts: sourceFacts, observedAt: T0 - 25, limitations: ['synthetic limitation'] }),
  });
  const snap = cache.read();
  assert.equal(snap.fresh, true);
  assert.equal(snap.observedAt, iso(T0 - 25));
  assert.equal(snap.ageMs, 25);
  assert.deepEqual(snap.facts, { thermal: 'nominal', cpuCount: 12, nested: { a: 1 } });
  assert.deepEqual(snap.limitations, ['synthetic limitation']);
  assert.equal(Object.isFrozen(snap), true);
  assert.equal(Object.isFrozen(snap.facts), true);
  assert.equal(Object.isFrozen(snap.facts.nested), true);
  assert.throws(() => { snap.facts.thermal = 'critical'; }, TypeError);
  assert.equal(snap.facts.thermal, 'nominal');

  sourceFacts.thermal = 'critical';
  sourceFacts.nested.a = 2;
  clock.set(T0 + 100);
  const cached = cache.read();
  assert.equal(cached.facts.thermal, 'nominal', 'probe input mutation does not leak into the cache');
  assert.equal(cached.facts.nested.a, 1);
});

test('peek() never probes and reports truthful status and age from the cache', () => {
  const clock = makeClock(T0);
  let calls = 0;
  const cache = createLiveHostFactsCache({
    ttlMs: 1000,
    now: clock.now,
    probe: () => {
      calls += 1;
      return { sampledAt: iso(clock.value), thermal: 'nominal' };
    },
  });

  const empty = cache.peek();
  assert.equal(empty.status, 'unknown');
  assert.equal(empty.fresh, false);
  assert.equal(empty.observedAt, null);
  assert.equal(calls, 0);

  cache.read();
  clock.set(T0 + 500);
  const p = cache.peek();
  assert.equal(p.fresh, true);
  assert.equal(p.ageMs, 500);
  assert.equal(p.observedAt, iso(T0));
  assert.equal(calls, 1);

  clock.set(T0 + 5000);
  const stale = cache.peek();
  assert.equal(stale.status, 'stale');
  assert.equal(stale.fresh, false);
  assert.equal(stale.ageMs, 5000);
  assert.equal(stale.observedAt, iso(T0));
  assert.equal(calls, 1, 'peek never triggers a probe');

  const after = cache.read();
  assert.equal(calls, 2);
  assert.equal(after.fresh, true);
  assert.equal(after.observedAt, iso(T0 + 5000));
});

test('clock failure never produces fresh: unknown without a sample, stale with the last observedAt after one', () => {
  const clock = makeClock(T0);
  let broken = true;
  let calls = 0;
  const cache = createLiveHostFactsCache({
    now: () => {
      if (broken) throw new Error('clock down');
      return clock.value;
    },
    probe: () => { calls += 1; return { thermal: 'nominal' }; },
  });

  const unknown = cache.read();
  assert.equal(unknown.status, 'unknown');
  assert.equal(unknown.fresh, false);
  assert.equal(unknown.observedAt, null);
  assert.match(unknown.error, /clock/);
  assert.equal(calls, 0, 'the probe is not run when the clock cannot time the sample');

  broken = false;
  const okSnap = cache.read();
  assert.equal(okSnap.fresh, true);
  assert.equal(okSnap.observedAt, iso(T0));
  assert.equal(calls, 1);

  broken = true;
  const stale = cache.read();
  assert.equal(stale.status, 'stale');
  assert.equal(stale.fresh, false);
  assert.equal(stale.stale, true);
  assert.equal(stale.observedAt, iso(T0));
  assert.equal(stale.ageMs, null, 'age is unknown when the clock is unreadable — never reported as 0');
  assert.match(stale.error, /clock/);
});

test('clock rollback is not served as fresh: refresh is attempted, and failure stays stale with age null', () => {
  const clock = makeClock(T0);
  let calls = 0;
  let fail = false;
  const cache = createLiveHostFactsCache({
    ttlMs: 1000,
    now: clock.now,
    probe: () => {
      calls += 1;
      if (fail) throw new Error('rolled back');
      return { sampledAt: iso(clock.value), thermal: 'nominal' };
    },
  });
  cache.read();
  assert.equal(calls, 1);

  fail = true;
  clock.set(T0 - 500);
  const back = cache.read();
  assert.equal(calls, 2);
  assert.equal(back.status, 'stale');
  assert.equal(back.fresh, false);
  assert.equal(back.observedAt, iso(T0));
  assert.equal(back.ageMs, null);
  assert.match(back.error, /rolled back/);
});
