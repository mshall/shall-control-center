# V7.1 P0-07 — durable Execution Readiness check/recheck history (SW-409 / F4)

**Status:** BUILT · FIXTURE_TESTED (real createApp routes on a temp SQLite file, real loopback IdP; labelled synthetic host facts + injected `v7Now` clock)
**Task:** SW-409 / P0-07 / F4 · **Branch:** `swarm/v7-p007-readiness-history-persistence` · **Base:** `8e2b2c69ec42579342b873fa2c504d7ef3bac13a`
**Worktree:** `.worktrees/worker-409-readiness-history` · **As of:** 2026-12-23 (Asia/Dubai)

**Directive anchors read:** w373 independent validation §3 F4 / §4.4 (`docs/implementation/workstreams/v7-p007-readiness-independent.md`); w401 readiness defect fixes (`docs/implementation/workstreams/v7-p007-readiness-fixes.md`); `apps/local-runtime/src/app.js` readiness collectors/routes; `apps/local-runtime/src/readinessRuntime.js`; `apps/local-runtime/src/v7ReadinessWiring.js`; `packages/shall-product/src/executionReadiness.js`; existing readiness tests (runtime / fixes / independent / live-e2e).

## 1. Files changed

| File | Change |
|---|---|
| `apps/local-runtime/src/v7ReadinessHistory.js` | **NEW** — durable, bounded, content-free readiness check/recheck history: one `workforce_settings` JSON row, SHA-256 tamper-evident envelope, strict schema/sequence/entry validation, monotonic counter, 50-entry bound, last-recheck retention, explicit-corruption view, wrapper that returns the unchanged readiness snapshot with the durable `checkNumber`. |
| `apps/local-runtime/src/app.js` | **modified** — readiness history wiring only: import the module, build one store + wrapper around the existing `createExecutionReadinessRuntime(...)`, add `GET /api/v1/v7/readiness/history`. Existing readiness GET/POST bodies and the pure runtime are unchanged. **16,240 → 16,255 lines** (`< 16,277` gate). |
| `apps/local-runtime/test/v7-p007-readiness-history.test.js` | **NEW** — **9 tests**: module whitelist / integrity / prune, real-route 1→2→3 → restart → 4, recheck summary + time restore, bound 50 via routes, tamper/malformed fail closed, loopback IdP 401/403 owner-only, content-free real prompt, app.js extraction/line gate. |
| `apps/local-runtime/test/v7-p007-readiness-independent.test.js` | **modified (lead-approved stale-assertion update only)** — the w373 F4 probe asserted the old limit (`restarted.checkNumber === 1`, `readinessSettings === []`, in-memory comments). It now asserts persisted monotonic `checkNumber` (beforeRestart + 1, post-restart recheck + 1), the single `v7.readiness.history.v1` row, a bounded persisted row, and that no full snapshot / provenance / inputs are persisted. All other checks unchanged. |
| `docs/implementation/workstreams/v7-p007-readiness-history.md` | **NEW** — this handoff. |

No migration, no new table/column, no change to `readinessRuntime.js`, `v7ReadinessWiring.js`, the pure evaluator, UI/CSS, settings registry, package manifests or lockfiles. w401 F1–F3 behaviour is untouched (the same readiness collector/policy is passed to the same runtime inside the wrapper).

## 2. What is persisted

One existing `workforce_settings` row, **key `v7.readiness.history.v1`**, value schema `shall.v7.readinessHistory.state.v1` / version 1:

```json
{
  "schema": "shall.v7.readinessHistory.state.v1",
  "version": 1,
  "checkNumber": 55,
  "entries": [ /* last <= 50 entries, oldest -> newest */ ],
  "lastRecheck": { "checkNumber": 54, "checkedAt": "…", "recheck": { /* summary or null */ } },
  "updatedAt": "…",
  "integrity": "<sha256 hex of canonical JSON of everything except integrity>"
}
```

Each entry is a **content-free result summary only**:

| Field | Contents |
|---|---|
| `checkNumber` | durable monotonic sequence assigned by the store (1, 2, 3, … never reset) |
| `kind` | `check` (GET / non-recheck evaluation) or `recheck` (POST recheck) |
| `checkedAt` | readiness `evaluatedAt` of that evaluation (zone-qualified ISO) |
| `summary` | `status`, `supervisedReady`, `unattendedAllowed`, `unattendedReasonCode`, `needsRecheck`, `checkCount`, `enabledCount`, `notEnabledCount` |
| `results` | one `{ id, status, reasonCode }` per check (fixed 12 ids; codes only) |
| `recheck` | `null` or `{ previousEvaluatedAt, checkedAt, changedCount, unchangedCount, invalidatedCount, *UnattendedAllowed, *SupervisedReady (before/became/lost), invalidated:[checkId], changed:[{ id, from, to, fromReasonCode, toReasonCode }] }` |

**Never persisted** (strict whitelist in `buildReadinessHistoryEntry`): `checks[].evidence`, `reason`, `remedy` (any text), `provenance`, `sources`, `policy`, `inputs`/`observations`, `activeLeases`, `backups` timestamps, prompt text/title, prompt/project/workspace/user ids, lease owners, paths, tokens, cookies, credentials, raw snapshot JSON. Result-summary strings must match `^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,159}$`; anything else is rejected as corruption on read. The persisted row for 50 entries was ~60 KB in the route-bound run.

**Bound:** `V7_READINESS_HISTORY_DEFAULT_LIMIT = 50`. `record()` appends then keeps the last 50 entries; `checkNumber` keeps increasing (after 55 checks: entries are checkNumbers 6…55, `range {fromCheckNumber:6,toCheckNumber:55}`). `lastRecheck` is stored separately from `entries`, so the last recheck summary/time survives even after its entry is pruned. The persisted document is validated to have exactly `min(checkNumber, limit)` entries with consecutive numbers ending at `checkNumber`.

## 3. Behaviour (wire-up)

- **Every readiness evaluation goes through the wrapper** (`createV7ReadinessHistoryRuntime`) used by the existing GET / POST recheck routes and by qualification's server-side readiness snapshots: `assertHealthy()` → `runtime.check(options)` → `history.record(snapshot, { kind: options.recheck ? 'recheck' : 'check' })` → return `{ ...snapshot, checkNumber: durable }`.
- **Current readiness response preserved exactly.** The wrapper spreads the evaluator/adapter snapshot unchanged except `checkNumber` (which is now the durable value and continues after restart). The payload is still `{ readiness }` with the same 25 top-level keys, the same pure `recheck` diff shape (13 keys), 12 checks, provenance, sources, collection errors, etc. No `history` field is added to the readiness response. GET / POST routes, auth behaviour and status codes are unchanged when healthy.
- **Restore on boot.** The store verifies and reads the row on every `view()` / `record()` (no stale boot cache). Right after a restart the history GET already returns the persisted `checkNumber`, entries and last recheck; the next readiness check continues at `last + 1` (1 → 2 → 3 → restart → 4). The in-memory `previous` snapshot is intentionally not rebuilt from summaries (see Limits).
- **Latest status/history owner API:** `GET /api/v1/v7/readiness/history` → `200 { history }` where `history` has `schema: shall.v7.readinessHistory.view.v1`, `key`, `corrupt:false`, `corruption:null`, `checkNumber`, `entryCount`, `limit`, `entries` (oldest→newest, ≤50), `range {fromCheckNumber,toCheckNumber}`, `latest`, `lastCheckedAt`, `lastRecheckAt`, `lastRecheck`. It is behind the existing central V7 owner gate: signed-out **401 `auth/not-signed-in`**, signed-in non-owner **403 `authz/route-not-wired`**, instance owner **200**; rejected requests never reach the runtime/store and never advance history.
- **Tamper / corruption fail closed.** Any DB read error, JSON parse error, schema/keys mismatch, integrity mismatch, wrong entry shape, non-consecutive sequence or bound violation → `GET`/`POST /api/v1/v7/readiness*` return **503** `code: 'v7/readiness-history-corrupt'` with the reason in `error` and no readiness snapshot; `GET /api/v1/v7/readiness/history` returns **503** `{ error, code, history: { corrupt: true, corruption: { code }, checkNumber: null, entries: [] , …} }`. The corrupt row is never reset, rewritten or reported as a fresh empty history. `assertHealthy()` runs **before** the evaluator, so a corrupt store does not evaluate or advance the in-memory runtime; after the owner restores a valid row the next check continues at the preserved number (3 → repair → 3, then 4).
- Corruption reasons seen in the tests: `state-integrity` (field edit without re-hash), `state-parse`, `state-schema` (wrong schema or extra key, even with a recomputed digest), `state-sequence` (dropped entry with recomputed digest), `state-entries` (content-shaped invalid field), `state-bounds` / `state-updated` / `state-lastrecheck` are also validated.

## 4. Tests (new `v7-p007-readiness-history.test.js`, 9 tests)

1. **Helper whitelist** — entry has the strict `checkNumber/kind/checkedAt/summary/results/recheck` shape; `summary`/`results`/`recheck` contain only counts/ids/statuses/reasonCodes; synthetic raw prompt, path, evidence, remedy, provenance, inputs, sources and reason text are absent from the built entry.
2. **Helper monotonic + prune + last recheck** — in-memory SQLite `workforce_settings`: limit 3, 5 records → checkNumber 5, entries [3,4,5], `lastRecheck` still checkNumber 2 / its timestamp + diff; digest verifies; default limit 50.
3. **Helper corruption** — tampered field (integrity), non-JSON (parse), wrong schema, extra key with recomputed digest, dropped sequence with recomputed digest, invalid content-shaped field with recomputed digest → explicit corruption codes, `record()` throws `V7_READINESS_HISTORY_ERROR_CODE`/503 and the row is byte-identical afterwards; restoring the valid row resumes at 3.
4. **Real routes 1→2→3 → restart → 4** — GET 1, POST recheck 2, GET 3 (payload = `{readiness}`; readiness keys and recheck keys equal the pre-SW-409 shape), history shows kinds `[check,recheck,check]`, `lastRecheck` checkNumber 2 + time + diff counts; close + reopen same DB/dataDir → history GET is restored before any new evaluation; GET → 4 not 1, POST → 5 with `previousEvaluatedAt` = first post-restart snapshot; persisted row contains no evidence/inputs/remedy/provenance/sources/checks/policy/activeLeases.
5. **Bound via real routes** — 55 GET readiness calls → checkNumbers 1…55, history entries 6…55 (50), range, latest, lastCheckedAt; persisted row also has exactly 50 entries and checkNumber 55.
6. **Corruption via real routes** — 1→2, edit checkNumber without re-hash, restart: readiness GET/POST 503 `v7/readiness-history-corrupt`, history 503 with `corrupt:true` + `corruption.code: 'state-integrity'` + `checkNumber:null`; row unchanged. Restore valid row → next check 3. Parse corruption → same fail-closed with `state-parse`; restore → next check 4. Failed calls never advanced history.
7. **Owner-only via real loopback IdP** — signed-out history GET 401; owner readiness GET 1 then owner history 200 checkNumber 1; non-owner history GET (plain + spoofed ownerId query), POST recheck with owner spoof, POST history → 403 `authz/route-not-wired` and no history body; owner history stays at 1 after all rejected attempts; next owner GET readiness → 2; owner history → 2 entries.
8. **Content-free real prompt** — real project + prompt with a distinctive prompt text/title, set running with a secret lease owner; targeted readiness GET/POST `?projectId=&promptId=` (live snapshot `inputs` DOES contain the secret); history view + persisted row contain none of: prompt text, prompt/project/workspace/user ids, lease owner string, temp path, `/Users/`, `/tmp/`, evidence/remedy/reason/provenance/sources/inputs/checks/policy/activeLeases/backups fields; still holds `results` statuses/reason codes and `summary.checkCount = 12`.
9. **Extraction / line gate** — app.js `< 16277` lines (16,255), imports the helper once, constructs store + wrapper once, registers history route once and keeps existing GET/POST readiness registrations once; app.js contains none of the key/schema/canonical/validator/entry-builder tokens (logic lives in the helper); helper imports only `node:crypto`, does not import app.js, fs or http.

Regression: the readiness set (`history + independent + fixes + runtime + live-host-facts-cache + live-e2e + mission-extraction + pure evaluator`) is **76 tests / 74 pass / 0 fail / 2 skipped** (the two opt-in live-browser tests). `v7-p002-mission-extraction.test.js` line gate passes (7/7).

## 5. Verification commands and results

```bash
node --test apps/local-runtime/test/v7-p007-readiness-history.test.js
node --test \
  apps/local-runtime/test/v7-p007-readiness-history.test.js \
  apps/local-runtime/test/v7-p007-readiness-independent.test.js \
  apps/local-runtime/test/v7-p007-readiness-fixes.test.js \
  apps/local-runtime/test/v7-p007-readiness-runtime.test.js \
  apps/local-runtime/test/v7-p007-live-host-facts-cache.test.js \
  apps/local-runtime/test/v7-p007-readiness-live-e2e.test.js \
  apps/local-runtime/test/v7-p002-mission-extraction.test.js \
  packages/shall-product/test/executionReadiness.test.js
npm test --workspace @shall/local-runtime
npm test
npm run secret-scan
wc -l apps/local-runtime/src/app.js
```

| Command | Result |
|---|---|
| new `v7-p007-readiness-history.test.js` | **9 tests / 9 pass / 0 fail / 0 skipped**, ~15 s, Node v24.15.0 darwin arm64 |
| readiness set above | **76 tests / 74 pass / 0 fail / 2 skipped** (opt-in live browser tests) |
| `npm test --workspace @shall/local-runtime` | **1986 tests / 1924 pass / 0 fail / 62 skipped**, exit 0 (~412 s) |
| `npm test` (all workspaces) | run 3× during concurrent swarm load — **no clean root pass; every failure was an unrelated environment/timing flake**, no readiness-history failure (see §5.1) |
| `npm run secret-scan` | **passed: 1745 tracked text files, 0 findings** (current tree only) |
| app.js line gate | **16,255 lines** (`< 16,277`) |

### 5.1 Full-suite runs under concurrent swarm load

`npm test --workspace @shall/local-runtime` passed completely (1986 / 1924 pass / 0 fail / 62 skipped, exit 0). Root `npm test` was then run three times while several other worker suites were running on the same machine; none was fully green, but every failure was a non-readiness environment/timing flake and each affected test passed in another run (or in the green local-runtime workspace run):

- run 1 — `v7-p007-readiness-independent.test.js` healthy-fixture test: `TypeError: fetch failed` (`ECONNRESET`) talking to the loopback IdP during CPU contention; the same test passed alone (3.95 s) and in the green local-runtime suite. All other workspace blocks passed.
- run 2 — `v10-r03-synthetic-portfolio-rehearsal.test.js`: `remainingSamePrefixEntries: 1` because another concurrently running suite used the same OS-temp prefix (`shall-v10-r03-sw352-*`); `v64-owner-migration.test.js`: loopback IdP `fetch` `ECONNRESET`; `godotReference.test.js` (shall-product): headless Godot external self-test failure under load (it passed in run 1).
- run 3 (with an isolated `TMPDIR`; the `/tmp` prefix collision was gone) — `v64-account-providers.test.js`: real-keychain `SecureStoreError store_failed` under load; `v7-p001-real-evidence.test.js`: scheduler did not become idle before the timeout. Both passed in the green local-runtime workspace run; all other workspace blocks passed in this run.

**No failure was in the readiness-history logic or any readiness test.** A clean root gate should be re-run by the integrator after the concurrent swarm suites finish (the worktree was left clean after restoring the unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json` side effect that the full suite rewrites).

## 6. Limits (explicit)

- **Integrity is an unkeyed SHA-256 envelope** — tamper-evident, not a MAC. A writer who can edit SQLite can recompute the digest; structural validation still rejects malformed rows, but a deliberately re-hashed, well-formed edit is not cryptographically attributable. Same local model as the other `v7.*` state rows.
- **Single-process read-modify-write.** `record()` reads, verifies, allocates `checkNumber` and writes with one synchronous upsert. There is no cross-process lock/transaction: two processes sharing one DB could race and lose one update. The runtime is a single local process today (same assumption as the other v7 state).
- **No cross-restart diff synthesis.** The full previous snapshot (evidence/inputs/…) is deliberately not persisted, so the first POST after a restart has `recheck:null` until a post-restart GET; the next POST diffs against the first post-restart snapshot. History still restores `checkNumber`, all entries and the last recheck summary/time. The pure evaluator's `recheck` object is not fabricated from summaries.
- **No owner reset endpoint.** A corrupt row fails closed (503) until an owner restores a valid row (e.g. re-insert the last valid JSON) — there is no route that clears/reseeds the sequence, by design (a reset would fake freshness).
- **History is a content-free audit summary, not a forensic evidence store:** evidence objects, remedy text and provenance details are not kept. Old entries beyond the last 50 are pruned; `checkNumber` and `lastRecheck` survive pruning.
- **`checkNumber` counts every readiness evaluation through the wrapped runtime**, including the owner-only qualification routes' server-side readiness snapshots (if invoked) — not only the two readiness HTTP routes. Non-owner 403s and history GETs do not consume a number.
- **No UI surface in this slice:** the history is served by the owner API only; Settings → V7 Controls readiness UI is unchanged.
- **Scope note:** one lead-approved edit to `v7-p007-readiness-independent.test.js` (the w373 F4 stale assertions/comment) was required because it asserted the old in-memory limit; no other existing test changed. w401 F1–F3 and F5 are unchanged.

## 7. w373 F4 disposition

**FIXED.** Previously: one in-memory previous snapshot, restart reset `checkNumber` to 1, no persisted history. Now: `workforce_settings['v7.readiness.history.v1']` restores the bounded content-free history on boot, `checkNumber` continues monotonically across restart (verified 1→2→3→restart→4), the last recheck summary/time are persisted, corruption is explicit and fail-closed, and no raw prompt/secret/path data is stored. The remaining explicit limits are listed in §6.
