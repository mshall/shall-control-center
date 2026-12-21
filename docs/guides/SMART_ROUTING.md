# Smart Routing — implemented and remaining

## Implemented in this round

- `selectRoleForTask` resolves: explicit role → selected agent mapping → project policy setting → task capability hints → enabled general role.
- It refuses unknown/disabled explicit roles and agents from another organization.
- Prompt execution no longer calls a hardcoded `backend-engineer` role.
- Existing `routeForRole` mandatory gates remain authoritative: classification/local-only restrictions, role classification ceiling, benchmark floor, unattended eligibility, and role preference; weighted score uses only known criteria and stores rationale/alternatives.
- Project/repository/worktree/context hash is bound to each execution and checkpoint.

## Not complete

The full mission routing matrix (Automatic, Best Quality, Balanced, Fastest, Lowest Incremental Cost, Subscription Only, Local Only, Privacy First, Manual Agent/Model, Custom Project Policy with confidence-aware estimates) is **not** fully implemented. Existing routing modes cover automatic/balanced/max_quality/fast/cost/local_only; per-task measured quality, learned technology fit, quota/capacity state, and subscription-aware failover are partial or pending.

Never fabricate scores: unknown benchmark/history stays unknown and excluded/flagged. Any new mode must go through mandatory eligibility gates before scoring.
