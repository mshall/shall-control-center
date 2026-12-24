# V6 Game Studio production foundation

This stage builds on the V6 project/GDD/engine registry with **owner approval,
isolated design files, creative catalogue truth and $0-default cost governance**.
It does **not** claim an engine project, generated production assets or a playable
build yet.

## GDD approval and traceability

- Every new GDD record includes `traceability` (`source`, input concept,
  platforms, engine at generation, generation mode/time) and remains a draft
  until explicitly approved.
- `POST /api/v1/game-studio/games/:id/gdd/:gddId/approve` records owner,
  timestamp and optional note. Only the latest GDD version can be approved;
  older drafts cannot be approved after a newer version exists.
- Approval does not execute or build anything and is not a digital signature.
- The Game Studio GDD modal displays traceability, status, approval metadata and
  an **Approve this GDD draft** action for drafts.

## Isolated design workspace

When the runtime has a data directory, new games create a private scaffold at
`<dataDir>/game-projects/<gameId>/` with `game-project.json`, `README.md`,
`GDD-vN.md` and `latest-gdd.json`. IDs are validated and resolved-folder escapes
are rejected. There are no engine project files, binaries, downloaded assets or
absolute-path disclosures; `workspaceRef` is relative to the data directory.

## Creative provider catalogue

`GET/POST /api/v1/game-studio/creative-providers` exposes categories and truthful
connection state:

- **available locally:** the procedural canvas kit (`prov_shall_canvas`) and
  WebAudio synthesis (`prov_shall_webaudio`) — original local code; no
  third-party assets or network. Provider IDs and stored labels are stable
  compatibility identifiers.
- **catalog_only:** Owner-supplied asset import (not implemented) and
  owner-registered entries (recorded for planning; never presented connected).
- **disabled:** external creative marketplace — no account, terms review or paid
  call is connected.

Registering a provider validates category/cost class and always creates a
`catalog_only` entry. It does not enable any network or paid integration.

## Cost governance

- Every new game starts with a `$0` monthly budget (`game_budgets`).
- `POST /api/v1/game-studio/games/:id/budget` sets an explicit USD-cent cap
  (0…10,000,000 cents); `GET` returns limit/spent/remaining.
- `POST /api/v1/game-studio/games/:id/cost-checks` is a **non-charging** check:
  an amount within remaining budget records an `estimate` allow; above remaining
  records `denied` and returns the explanation. `spent_cents` is not silently
  charged and no provider is called.
- `GET .../cost-events` lists recent checks. The UI Budget & cost modal shows the
  boundary and records both outcomes.

## Verification

CP-096, `TEST_EVIDENCE.md`, `gameStudio.test.js` and
`reports/evidence/v6-game-studio-production-qa-2026-12-21.json` plus
`v6-game-production-page.png`, `v6-game-budget-denied.png`,
`v6-game-budget-allowed.png`.
