# W841 — Help human review UI evidence (round 241)

**SYNTHETIC TEMP-STORE ONLY — NOT a real human review decision.**
Task `WIRE-HELP-REVIEW-UI` P0 · branch `swarm/wire-help-review-ui` · base `f4a9d120` ·
worktree `.worktrees/worker-841-help-review-ui`.

| File | What |
|---|---|
| `live-smoke.json` | Opt-in live Chromium evidence: real w838 route on a temp SQLite runtime, loopback test IdP signed-in owner, temp COPIES of the Help source + review store via `helpSourcePath` / `helpReviewStorePath`, synthetic reviewer fixture. Contains the review hit log (7 hits), exact POST bodies, before/after file hashes, counts, RTL/mobile checks, page errors and request classification. |
| `screenshots/` | 8 PNG: 1440 EN overview (RED gate + 18/30 pending), article + real EN/AR content, form ready (checkbox gated), decision recorded (1/17 critical; gate still RED), 1440 AR RTL, 390 AR RTL, 390 EN, non-owner blocked note. Each digest is in `live-smoke.json.screenshotDigests`. |
| `pins-w678.json` | Machine-readable new v3-client / v3-style stats + hashes + unchanged source hashes for the w678 pin refresh. |

## Live run command

```
SHALL_W841_HELP_REVIEW_UI_E2E=1 \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
SHALL_W841_HELP_REVIEW_UI_E2E_SCREENSHOT_DIR=reports/evidence/help-review-ui-r241/screenshots \
SHALL_W841_HELP_REVIEW_UI_E2E_EVIDENCE=reports/evidence/help-review-ui-r241/live-smoke.json \
node --test apps/local-runtime/test/w841-help-review-ui-live-e2e.test.js
```

## Key results from `live-smoke.json`

- `ok: true`; `syntheticTempStoreOnly: true`; `realHumanDecision: false`;
  label **SYNTHETIC TEMP-STORE ONLY — NOT a real human review decision**.
- 7 real review-API hits total: GET (open, no query) → GET `?articleId=emergency-stop`
  (selection) → POST `/decisions` → POST `/comments` → GET (Refresh, articleId) →
  GET (Arabic reload) → GET (English mobile reload). No POST happened before the explicit click.
- Decision POST body exactly `{articleId, decision, reviewer, humanAttestation:true, note,
  expectedArticleDigest}`; comment POST body exactly `{articleId, reviewer, text,
  expectedArticleDigest}` (no `humanAttestation`).
- Critical counts after decision: approved 1, pending 17, remaining 17, reviewed 1.
  Gate still `false`, source reviewed still `false`; `RED · not ready` still rendered.
- Real `docs/help/shall-help.v1.json` sha `0258c2a9…` and real
  `docs/help/review/help-review-state.v1.json` sha `ce055f51…` unchanged before/after;
  only the temp store copy hash changed.
- 0 external network requests; 0 page errors; 0 failed review/help requests.
  (Unrelated Settings 503s: `/api/v1/updates/status` ×3; one unrelated
  `/api/v1/plugins/adapters/status` ERR_ABORTED on reload; recorded in the JSON.)
- Non-owner signed-in context: `data-help-review-blocked="non_owner"`, no new review hits.

## Unit / VM evidence

`apps/local-runtime/test/w841-help-review-ui.test.js`: 28 pass / 0 fail (pure renderers +
real v3-client VM flow with mocked fetch; no network, no real store). See
`docs/implementation/workstreams/w841-help-review-ui.md` for the coverage list.
