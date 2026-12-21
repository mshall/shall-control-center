# Shall Control Center — unified product architecture (V5 + V6.0)

## One platform, three experiences

Shall keeps one local-first runtime, one SQLite store, one scheduler, one identity/
workspace/project model, one model registry/router, one agent/workforce system, one
action/notification/audit layer and one artifact/evidence system.

V6 adds a primary experience layer:

```
Chat        general assistant + existing conversations/projects
Code        engineering workspace over V2–V5 work (projects, backlogs, progress,
            missions, reality, autopilot, previews, traceability, actions)
Game Studio V6 module: game project records, deterministic GDD draft versions,
            engine adapter registry/discovery and (future) creative production
```

The persistent primary tabs live in the existing V3 shell. All views still route
through the same client state and runtime APIs; no second app, database, scheduler
or model registry is created.

## V6 runtime modules (current)

- `GameStudioService` (`packages/shall-product/src/gameStudio.js`)
  - `game_projects`: concept/name/genre/platforms/engine/status per project.
  - `game_design_docs`: versioned JSON draft sections with explicit assumptions.
  - `game_engine_registry`: adapter-key/install-path/version/status discovery rows.
  - API under `/api/v1/game-studio`: games, GDD draft creation, engine list,
    discover and configure toggle.
  - No engine process is launched, no project files are generated, no build is
    claimed. Engine detection is filesystem/Info.plist inspection only.

## Boundaries still to build

UI controls for permissions/model selection exist as a foundation but do not yet
enforce/replace the V5 execution policy/router. Game Studio creative tools,
character/world/animation/audio studios, builds, monetization, remote game review
and cost enforcement remain pending and are tracked in `V6_ACCEPTANCE_REGISTER.md`.

## Documentation map

- `V6_MASTER_REQUIREMENTS.md`, `V6_IMPLEMENTATION_ROADMAP.md`,
  `V6_ACCEPTANCE_REGISTER.md` — V6 entry points.
- `UNIFIED_REQUIREMENTS_TRACEABILITY.md`, `V5_ADDENDUM_TRACEABILITY.md`,
  `V5_ROADMAP.md`, `V5_QA_REPORT.md`, `CURRENT_CHECKPOINT.md` — V5 and earlier.
- `ARCHITECTURE_DECISIONS.md` — decisions (latest ADR-058 onwards for V6).
