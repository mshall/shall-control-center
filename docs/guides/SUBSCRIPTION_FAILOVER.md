# Subscription Exhaustion and Failover

## Existing guarantees preserved

- Paid categories C–F stay disabled by default under the $0 policy.
- A provider is eligible only from live providers-table evidence: authenticated + verified unattended eligibility for unattended CLI dispatch; otherwise the route returns a queued handoff or waiting state.
- Provider CLI exit zero is unverified work; it can move to `code_review` but cannot reach `done`.
- Cancellation and scheduler durability preserve queued/running/waiting state across restart (with the documented Cezar-integration gap).

## What is not implemented yet

- Normalized capacity states and provider-reported reset times are not available from all CLIs; unknown quota must remain Unknown, not invented.
- Automatic failover on quota exhaustion, exponential backoff/circuit breakers, recovery probes, checkpoint handoff to a different provider, and “original agent takes back” policy are **not** completed end to end.
- The existing rule remains: do not evade rate limits, rotate accounts, spoof clients, or convert subscription work to paid APIs without scoped authorization.

Any future failover must transfer only authorized context, reuse verified checkpoint evidence, avoid duplicate edits, and notify the owner.
