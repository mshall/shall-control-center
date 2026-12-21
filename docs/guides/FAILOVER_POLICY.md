# Failover Policy

## Status and scope

`packages/shall-router/src/failover.js` provides **pure policy building blocks** for provider failure classification, bounded retries, a circuit breaker, gated alternative selection, and recovery-probe scheduling.

> **Not wired yet:** this module is not imported by the router, scheduler, policy engine, or UI. It does not dispatch work, persist state, sleep, set timers, call the clock, read provider credentials, or rotate accounts. The lead must integrate it. No automatic failover or checkpoint handoff is claimed complete by this guide.

The module is self-contained (no runtime imports) and is tested directly with:

```bash
node --test packages/shall-router/test/failover.test.js
```

## Non-negotiable policy

- **$0 additional spending:** only cost classes **A** (fully local inference) and **B** (existing eligible subscription) are allowed. C–F are always blocked by `evaluateFailover`, even if a caller puts them in `policy.allowedCostClasses`. That option can only narrow the A/B set.
- **Classification privacy:** `confidential`, `highly_confidential`, and `restricted` work requires local capacity. `policy.localOnly: true` applies the same gate to any classification. Missing/unrecognized classification fails closed.
- **Eligibility is live evidence:** a candidate passes only with `eligible === true` and normalized `health === "available"`. The helper does not fetch that evidence.
- **No invented evidence:** unknown quality is excluded, not estimated. Unknown `currentLoad` is flagged and left out of the score rather than guessed. Unknown failure output stays `unknown`.
- **Provider terms:** no bypass, paid fallback, or account rotation. When `failure.provider` is supplied, candidates from that provider are excluded as a conservative same-provider/account-rotation guard. An alternative must be pre-verified as eligible.
- **Preserved work:** every decision says `preserveWork: true`. A caller must checkpoint/hand off only authorized context, avoid duplicate edits, and notify the owner before another provider continues the work.

## Normalized provider states

`PROVIDER_STATES` (and `PROVIDER_STATE_SET`) contains exactly:

| State | Meaning | Default `retryable` | Default `handoffRecommended` |
| --- | --- | --- | --- |
| `available` | No provider failure | `false` | `false` |
| `busy` | Temporarily busy/overloaded | `true` | `true` |
| `degraded` | Runtime failure, crash, or local memory pressure | `true` | `true` |
| `rate_limited` | Provider rate limit / HTTP 429 | `true` | `true` |
| `quota_exhausted` | Quota or usage limit exhausted | `false` | `true` |
| `subscription_expired` | Existing subscription is expired/lapsed | `false` | `true` |
| `auth_required` | Login, token, or HTTP 401 needed | `false` | `true` |
| `offline` | Network or provider unreachable | `true` | `true` |
| `disabled` | Provider/account/service disabled or revoked | `false` | `true` |
| `unknown` | Ambiguous or insufficient evidence | `false` | `false` |

There is one signal-specific exception: **context length exceeded** maps to `state: "degraded"`, `retryable: false`, `handoffRecommended: true`. Retrying the same request/model will not fit, so a different model, provider, or explicitly resized context is required.

## Failure classification

```js
classifyProviderFailure({
  state?,       // already-normalized state; a known non-unknown state wins
  exitCode?,    // process exit code
  output?,      // string, Buffer, Error, or serializable object
  signal?,      // e.g. SIGKILL, SIGSEGV
  provider?,    // context only; does not change mapping
  now?,         // epoch ms; required only to convert absolute reset times
})
```

Returns `{ state, retryable, handoffRecommended, reason, retryAfterMs? }`.

Classification uses only clear observed patterns, in this order:

1. Expired subscription/plan/membership.
2. Provider/account/service disabled, revoked, suspended, or deactivated.
3. Authentication required: 401, unauthorized, not logged in, login required, failed authentication.
4. Quota/usage/credits exhausted, exceeded, depleted, or limit reached.
5. Rate limit: `rate limit`, `too many requests`, throttling, or 429.
6. Context length/window exceeded.
7. Local out-of-memory or memory pressure.
8. Runtime crash: crash wording, `ENOENT`, crash signals, or exit 124/137.
9. Network/offline: offline, network unreachable, DNS/fetch failure, ECONNREFUSED/ECONNRESET/ENOTFOUND/ETIMEDOUT, connection failure.
10. Busy/overloaded capacity or HTTP 503.
11. Exit code 124 or 137, or a crash signal (SIGKILL, SIGSEGV, SIGABRT, SIGBUS, SIGILL, SIGFPE).

Anything else remains `unknown` with `retryable: false`, `handoffRecommended: false`, and **no** `retryAfterMs`. A bare exit code (for example `1`), a bare non-crash signal (for example `SIGTERM`), or generic error text is not enough to classify. `provider` never changes the mapping; rate-limit and quota reasons explicitly reject account rotation. Precedence is intentional when one message contains more than one clear signal.

### Reset-time parsing

`retryAfterMs` is present **only** when an explicit delay can be parsed reliably:

- `Retry-After: 30` / `retry_after: 30` → seconds, per HTTP convention.
- `Retry-After: 1500ms` or JSON `retryAfterMs` / `retry_after_ms` → milliseconds.
- Explicit relative text such as `try again in 20s` or `resets in 2 hours`.
- JSON `resets_at` / `reset_at` / `reset_time` as a timezone-qualified date or epoch seconds/milliseconds; HTTP-date `Retry-After` values.
- Absolute reset dates require the optional `now` (epoch ms). Without `now`, an absolute date is ignored rather than guessed. Relative delays still work without `now`.

There is no default reset delay. Rate limiting, quota exhaustion, malformed values, and ambiguous output do not get an invented `retryAfterMs`. Explicit provider delays are preserved (not capped by backoff), including values of zero.

## Backoff

```js
backoffDelay(attempt, { baseMs = 1000, maxMs = 60000, jitter }?)
```

`attempt` is a **zero-based** retry index:

```text
capped = min(maxMs, baseMs * 2 ** attempt)   // attempt 0 -> baseMs
```

Without `jitter`, the exact capped value is returned. `jitter` may be a number in `[0, 1]` or a zero-argument function returning one. Jitter uses full jitter: `floor(capped * fraction)`. The function never calls `Math.random`; deterministic callers inject a deterministic number/function. Invalid attempts, bounds, and jitter values throw. The result is always between `0` and `maxMs` when a positive `maxMs` is supplied.

## Circuit breaker

### Pure helper

```js
circuitState({
  failures,                    // consecutive failure count
  openedAt,                    // epoch ms or null
  now,                         // epoch ms (needed once open)
  cooldownMs = 300000,         // 5 minutes
  failureThreshold = 3,
}?)
```

Returns:

```js
{
  state,            // 'closed' | 'open' | 'half_open'
  probe,            // true only when a half-open probe is due
  allowRequest,     // true for closed and half-open probe
  failures,
  failureThreshold,
  openedAt,
  nextProbeAt,
  retryAfterMs,     // open: remaining cooldown; closed/half_open: 0
}
```

- `failures < failureThreshold` → `closed`.
- Threshold reached with a recorded `openedAt` and `now < openedAt + cooldownMs` → `open`, `probe: false`, `allowRequest: false`.
- `now >= openedAt + cooldownMs` → `half_open`, `probe: true`, `allowRequest: true`. The boundary is inclusive.
- Threshold reached with `openedAt: null` → `open`, but `retryAfterMs` and `nextProbeAt` are `null`: the helper does not invent an open time.

### Stateful convenience wrapper

`new CircuitBreaker({ failureThreshold = 3, cooldownMs = 300000 })` exposes:

- `snapshot(now)` — pure `circuitState` result.
- `recordFailure(now)` — increments failures; at/above threshold records/refreshes `openedAt` and returns the snapshot.
- `recordSuccess()` — clears failures and `openedAt`, returning a closed snapshot.
- `failures`, `openedAt` — current counts/timestamp.

All times are supplied by the caller; the class has no clock, timer, or persistence. A half-open result says a probe is due, but does not prevent concurrent probes: the integrator must persist the breaker and allow **one** probe at a time. One successful probe may call `recordSuccess()`; a failed probe calls `recordFailure(now)` to restart the cooldown.

## Alternative evaluation

```js
evaluateFailover({ failure, candidates, policy })
```

`failure` is normally the return value of `classifyProviderFailure`, optionally extended with caller context:

- `provider` — failed primary; matching candidate providers are excluded.
- `consecutiveFailures` (or `failures`/`failureCount`) — consecutive unknown failures for thresholding.
- `circuitOpen` — explicitly says the persisted circuit is open for an unknown failure.
- `retryAfterMs` — explicit delay parsed elsewhere.

Candidate fields:

```js
{
  provider,
  model,
  costClass,       // 'A' or 'B' only
  eligible,        // must be strict true (verified live evidence)
  health,          // normalized state; must be 'available'
  currentLoad,     // optional normalized number in [0, 1]
  quality,         // measured 0–100; `benchmarkScore` is accepted as the existing-router alias
  local?,          // optional explicit local evidence (otherwise costClass A is local)
  locality?,       // optional 'local' | 'external' | 'remote'
}
```

Policy fields:

```js
{
  classification,            // required: public | internal | confidential |
                             // highly_confidential | restricted
  localOnly,                 // optional boolean; true enforces the privacy gate
  minQuality,                // optional 0–100, default 0; minBenchmark is an alias
  loadWeight,                // optional 0–1, default 0.1
  allowedCostClasses,        // optional subset of ['A', 'B']; C–F are always denied
  unknownFailureThreshold,   // positive integer, default 3
  now,                       // optional epoch ms used only for reset text parsing
}
```

### Mandatory gates

Every candidate is rejected with explicit reasons unless it passes:

1. **Privacy/classification:** classification must be recognized; protected classes and `localOnly` require local capacity. A candidate is local with `local: true`, `locality: "local"`, or cost class A unless explicitly marked external.
2. **Cost:** cost class A or B only. C–F are blocked by the $0 policy regardless of policy input; unknown/missing cost class is blocked.
3. **Eligibility:** `eligible === true`.
4. **Quality threshold:** finite measured quality from 0–100 and `quality >= minQuality`. Missing/null quality is excluded as unknown, never estimated.
5. **Availability:** `health` must be the normalized `available` state.
6. **Different provider:** when `failure.provider` is present, candidates from that provider are rejected to avoid same-provider retries/account rotation.

Rejected candidates appear in `rejected: [{ index, provider, model, reasons }]`. They do not contribute to selection.

### Unknown failures

- `available` → `decision: "retry"`, no switch.
- A known non-available state (`rate_limited`, `quota_exhausted`, `offline`, `degraded`, `auth_required`, `subscription_expired`, `disabled`, `busy`) → failover is eligible.
- `unknown` → `decision: "retry"` with no candidate while `consecutiveFailures < unknownFailureThreshold` (default 3). At or above threshold, or when `circuitOpen: true`, alternatives may be considered. An ambiguous single error never immediately switches.

### Scoring and ranking

Only eligible, measured candidates are scored. With known `currentLoad`:

```text
loadHeadroom = (1 - currentLoad) * 100
score = round3(quality * (1 - loadWeight) + loadHeadroom * loadWeight)
```

Default `loadWeight` is `0.1`; set it to `0` for quality-only scoring. If `currentLoad` is missing or outside `[0, 1]`, `score = quality`, `scoreParts.loadHeadroom = null`, and `candidate.flags` includes `"currentLoadUnknown"`. No load value is invented.

Ranking is deterministic: score descending, then quality descending, then lower known load, then case-insensitive provider/model ascending. Ties never depend on input order alone.

### Decision shapes

| `decision` | Meaning | Key fields |
| --- | --- | --- |
| `failover` | Strongest eligible alternative selected | `candidate` (copy with score, scoreParts, flags), `score`, `scoreParts`, `rationale`, `rejected`, `ranked`, `preserveWork: true` |
| `retry` | Keep original provider; no switch yet | `candidate: null`, `reason`, `preserveWork: true`, unknown count/threshold |
| `waiting` | Failover warranted but no candidate passed | `candidate: null`, `reason`, `rejected`, `ranked: []`, `preserveWork: true` |

`evaluateFailover` does not mutate input candidates. `preserveWork: true` is a caller obligation, not evidence that a checkpoint was copied. A selected candidate is only a policy recommendation based on supplied evidence — the caller must verify it is still live before dispatch.

## Recovery probe scheduling

```js
recoveryProbe({ failure, policy: { cooldownMs?, provider? }, now })
```

`now` is required epoch milliseconds. The default cooldown is **300000 ms (5 minutes)**. The helper returns one value; it does not sleep, loop, or schedule a timer.

```text
delayMs = max(policy.cooldownMs ?? 300000, explicit failure.retryAfterMs ?? 0)
dueAt = now + delayMs
```

- `action: "probe"`, `probe: true`, `provider`, `state`, `cooldownMs`, `delayMs`, `dueAt`, and `retryAfterMs` only if explicit.
- If a valid explicit reset delay is longer than the cooldown, it governs; if shorter, the documented cooldown still applies.
- If the provider is already `available`, returns `action: "none"`, `probe: false`, `dueAt: null`, `delayMs: null`.
- Original provider resolution prefers `failure.provider`, then `policy.provider`. A plain `classifyProviderFailure` result does not contain `provider`; retain it in the failure record or pass `policy.provider`.
- The caller persists the schedule and, at `dueAt`, rechecks the **original provider**, revalidating eligibility/authentication before dispatching. It must not rotate accounts or interpret a probe as proof of recovery.

## Integration boundary and limitations

- **Not wired:** `packages/shall-router/src/index.js`, `roleRouting.js`, and `package.json` exports are untouched by this worker. The integrator must import/export the new module and add the runtime call sites.
- **No scheduler or persistence:** there is no state store, checkpoint transfer, single-probe lock, lease, owner notification, or failure-history table here. `CircuitBreaker` is in-memory and the caller supplies every timestamp/count.
- **Supplied evidence only:** candidates, health, eligibility, quality, load, and failure counts are caller evidence. The module cannot verify that a provider is live or that a benchmark is trustworthy.
- **Pattern coverage:** CLI/provider error wording varies. The classifier covers clear documented patterns and intentionally returns `unknown` for everything else. Provider-specific wording can pass an explicit normalized `state`; do not add guessed fallbacks.
- **Reset coverage:** explicit `Retry-After`, relative retry text, and supported reset fields are parsed; unknown/malformed reset data stays absent. Absolute reset conversion requires `now`.
- **Conservative provider guard:** same-provider candidates are excluded when `failure.provider` is present. A same-provider larger-context model change is consequently not selected by this helper; handle that narrow case separately with explicit provider-terms and account evidence.
- **No paid authorization path:** C–F remain blocked by design. A future scoped-authorization integration belongs in the real policy engine and must not be simulated by passing `allowedCostClasses`.
- **No automatic recovery claim:** a probe schedule or a successful later probe does not automatically switch work back. The integrator must define safe checkpoint, duplicate-edit prevention, owner notification, and original-provider take-back rules.
