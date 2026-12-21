# V6 game production workforce planning

Migration `0056_v6_game_workforce` adds a seedable role catalogue and per-game
planning assignments. **These are planning metadata only** — they do not hire,
pay, schedule or execute an agent, do not grant tool permissions, and do not
claim a person/agent is working.

## Seeded roles (12)

Game Director, Producer, Game Designer, Narrative Designer, Gameplay Engineer,
Technical Artist, Character Artist, Environment Artist, Animator, Audio
Designer, QA Tester, Release Manager. Each has discipline, description,
responsibilities (2) and capabilities (3).

## Service / API

- `listGameRoles({gameId})` seeds idempotently and returns roles + `assigned`
  assignment view for that game; `listGameAssignments(gameId)` returns active
  rows.
- `assignGameRole(gameId,{roleSlug,assignee='Owner-planned',status:'planned'|'active'|'inactive',notes})`
  validates game/role/status; upserts one assignment per game+role.
- `removeGameRole(gameId,roleSlug)` removes the planning assignment.
- GET `/api/v1/game-studio/workforce/roles?gameId=`, GET
  `/api/v1/game-studio/games/:id/workforce`, POST `.../workforce/assign`,
  POST `.../workforce/remove`.
- Game card **Workforce** opens role cards with responsibilities/capabilities
  and Plan/Activate/Deactivate/Remove actions.

## Optional AgentOrg agent link (CP-114)

Migration `0058_v6_workforce_agent_link` adds nullable `agent_id` to assignments.
`assignGameRole(...,{agentId})` validates the agent exists and belongs to the
**organization of the game project** (game → project → workspace → org); if
supplied, the agent name becomes the assignee unless an explicit assignee was
given. Assignment view exposes `agentId`/`agentName`; `listGameAgents(gameId)`
returns same-org AgentOrg agents (id/name/role/lifecycle). UI offers a
"Planning slot only" or same-org agent dropdown per unassigned role and shows
the linked agent name/status. Clearing the link with `agentId:null` reverts to
Owner-planned. This still does not create AgentOrg work-item assignments,
schedules or execution.

## Verification

Product test `gameWorkforce.test.js`: 12-role seed/idempotence, game-scoped
assignment, update to active, validation failures, removal/idempotent remove.
Browser QA `reports/evidence/v6-workforce-qa-2026-12-21.json` +
`v6-game-workforce.png`: 12 roles, planning boundary shown, Game Designer
planned → Owner-planned, activated → active · Owner-planned, zero console
errors.

**Limits:** optional same-org AgentOrg link is planning metadata only; no task dispatch,
permissions, workload/capacity accounting, hiring/payment or role-specific
prompt templates. Future work must supply that integration explicitly.
