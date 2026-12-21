# Cost Governance

- Policy engine default: monthly additional budget **$0**, categories enabled `["A","B"]` only (local inference, existing eligible subscriptions). Paid API/cloud/GPU categories remain gated behind scoped, expiring owner authorization.
- No provider call in this mission intentionally consumed paid APIs, cloud workers, GPUs or model downloads. DeepSeek handoff is manual and no API was enabled.
- Tests assert the zero-spend default; existing cost records are `actual` vs `estimated` only, never presented as verified savings.
- Usage/cost UI and global/workspace/project/agent/task budget scopes with approval thresholds and forecasting are only partially represented in the existing repository. A full budget hierarchy/alerting implementation is a remaining gap, not claimed complete.
- Operational cost of local computation is not a financial saving claim; local electricity/hardware cost is not fabricated.
