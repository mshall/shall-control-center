# Workforce Pilot — 2026-11-27

Synthetic end-to-end run of the AI Engineering Workforce loop against an isolated database (/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/pilot-workforce-CCuLBA).

## Steps
- **initiative** — pwi_init with items pwi_a (design) and pwi_b (implementation, depends on A)
- **routing A** — waiting — no eligible capacity after mandatory gates — work waits for authorized execution capacity
- **routing B** — waiting — no eligible capacity after mandatory gates — work waits for authorized execution capacity
- **kanban** — A → done; B → in_progress

## Checks
- ✅ **team template applied** — 6/6 roles assigned to project
- ✅ **template re-apply adds nothing** — second apply added 0
- ✅ **routing decisions persisted with rationale** — two rows in routing_decisions
- ✅ **self-approval rejected by maker-checker** — no REVIEW_APPROVED event from a role other than the implementer
- ✅ **independent approval satisfies maker-checker** — different role approved
- ✅ **quota-exhaustion handover recorded** — HANDOVER_CREATED on item B
- ✅ **paid API fallback disabled by default** — automation.paidFallback=false
- ✅ **no paid providers authenticated in pilot** — fallback would have nowhere to go
- ✅ **deployment blocked without owner approval** — DEPLOYMENT_APPROVAL_REQUESTED pending; no approval row
- ✅ **delegation depth cap enforced** — chain beyond limit rejected
- ✅ **collaboration feed populated** — 17 events in feed
- ✅ **dedup prevented duplicate events** — 17 durable rows

**Result: 12/12 checks passed.**