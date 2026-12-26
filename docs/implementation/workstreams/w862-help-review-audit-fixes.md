# W862 — Help review audit fixes (W857 F4 + F5)

> **Status:** COMPLETE · **Task:** FIX AUDIT F4/F5 · **Tree:** `tree-5b69afa374319480`
> **Worker:** `w862-help-review-audit-fixes` · **Branch:** `swarm/fix-help-review-audit-findings`
> **Worktree:** `.worktrees/worker-862-help-review-audit-fixes` · **Base HEAD:** `add66668fd0b8e68147336520c506ef2d83f17fb` (verified; includes W857 audit)
> **As of:** 2026-12-26 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Evidence:** [`reports/evidence/w862-help-review-audit-fixes-r246/`](../../../reports/evidence/w862-help-review-audit-fixes-r246/README.md)
> **Scope:** local-only. No push/PR/fetch/`gh`; no Kiorly; zero spend/credentials/network; no full L4; no pins/R01 edits; no real Help source/review-store write. No `app.js`/`v3-client.js` edit. W857 audit test/repro/evidence untouched.

## 1. Answer first

**F4 and F5 are fixed.** The shared review-store validator now rejects
event-log-inconsistent evidence (including `decision.note` and
`decision.sourceVersion`), chooses the latest decision by highest `seq`, requires
contiguous ascending event order/counters and strict canonical ISO 8601 UTC
timestamps. Loading any review store now validates the full v1 shape up front;
malformed stores make the owner API answer **503 `help-review/storage-unavailable`
with `reason:'store-invalid'`** without writing, and the CLI exits **1
`STORE_INVALID`** without writing.

W857's 17-test audit suite still passes. The new W862 suite is **8/8 pass**.
The combined run of W862 + all related Help review suites is **95 tests, 95
pass, 0 fail, 0 skipped** (see §4). In the W857 repro F4 reports **NOT
REPRODUCED**; a temporary repro copy that guards the old-200 assumption reports
**F4 and F5 NOT REPRODUCED** while F1/F2/F3/F6/F7 still reproduce (owned by
w860/w861).

## 2. What changed

| File | Change |
|---|---|
| `scripts/help-review.mjs` | New shared validator: `validateReviewStore(store, sourceInfo, label)` (strict current-source binding, used by promotion), `validateReviewStoreShape(store, label)` (source-independent, used by load), `isStrictReviewTimestamp`, `REVIEW_STATE_VERSION`. `loadReviewStore()` now validates shape/evidence at load and rethrows `STORE_INVALID` with a precise reason (never mutates the file). `normalizeAt()` now accepts only ISO 8601 date-time input (offset/no-millisecond forms allowed on input and normalized to UTC); loose `Date.parse` strings such as `2026-1-1` or human dates are rejected. |
| `scripts/help-review-promote.mjs` | `validateReviewStore()` is now the shared current-source-bound validator (same `STORE_*` codes/exit-1 class via a `HelpReviewPromoteError` wrapper); duplicated local validation helpers removed. Promotion/merge/backup behavior is otherwise unchanged. |
| `apps/local-runtime/src/helpReviewApi.js` | **Unchanged by design.** Its loader already calls `loadReviewStore()`, and `loadFreshStore()` already maps `STORE_INVALID` to fixed 503 `help-review/storage-unavailable` `reason:'store-invalid'` (template checks map it to `store-template-invalid`). No new API surface. |
| `apps/local-runtime/test/w862-help-review-audit-fixes.test.js` | New W862 regression suite (8 tests) — F4 validator with the W857 repro's three mutations + extra note/sourceVersion/sequence/counter/comment cases, F5 malformed store matrix through loadReviewStore/API/CLI, valid older-snapshot load, write round-trip, real-file hashes. |
| `docs/implementation/workstreams/w862-help-review-audit-fixes.md` | This report. |
| `reports/evidence/w862-help-review-audit-fixes-r246/` | Evidence: combined test output, W857 repro-after-fix output, hashes/summary, secret scan. |

### 2.1 F4 — event-log-consistent decision evidence

`validateReviewStore` (and the shape validator for source-independent fields):

- `decision` must equal the `decision_recorded` event with the **highest `seq`**
  for that article (not the array-last event) in every field:
  `decision`, `reviewer`, `humanAttestation`, `decidedAt`↔`at`,
  `articleDigest`, **`note`**, **`sourceVersion`**. Absent and `null`
  `note`/`sourceVersion` are treated equivalently; a real value must match.
- A current decision without a decision event and a decision event without a
  current decision are both rejected (`STORE_EVIDENCE_INCONSISTENT`).
  Comments must match their `comment_added` event (reviewer/at/digest), and
  orphan comment events are rejected.
- Events must be **unique, contiguous and ascending by array position**
  (`events[i].seq === i + 1` starting at 1). `counters.nextEventSeq` must equal
  `events.length + 1`; `counters.nextCommentId` must equal comment count + 1.
  Comment ids are contiguous `c1..cN`, per-article comments ascend by id, and
  `comment_added` events follow ascending comment ids.
- Stored timestamps (`createdAt`, `updatedAt`, `decision.decidedAt`, `comment.at`,
  `event.at`) must match the canonical UTC form produced by
  `new Date(...).toISOString()` (`YYYY-MM-DDTHH:mm:ss.sssZ`), be a real calendar
  instant and round-trip exactly. Date.parse-only forms, missing milliseconds,
  offsets and human strings are refused.
- Unknown fields at every level still reject (`STORE_UNKNOWN_FIELD`).
- Full validation still requires the store's `helpSource` snapshot (path,
  schema, version, sha256, semanticHash, article/critical counts) and exact
  article set/digests/criticalSafety flags to match the current Help source.

### 2.2 F5 — malformed store rejected at load

`loadReviewStore()` now requires valid top-level schema/version/keys,
strict timestamps, `helpSource` shape (and internal `articleCount`/
`criticalCount` consistency in the source-independent mode), `policy` flags and
strings, `articles` as a **plain non-array object with ≥1 entry** and the exact
v1 entry shape (`criticalSafety` bool, `articleDigestAtInit` hex, `decision`
null or a valid decision, `comments` array of valid comments), `events` array,
`counters` object with exact positive counters, `reviewerOrder` array of unique
stored article ids, and full decision/comment↔event consistency.

- Real repository template (0 events, 0 decisions, 18 critical pending) still
  loads and validates.
- Stores written by `recordDecision`/`recordComment` still load; the new test
  round-trips an API decision and reloads it as `approved`.
- A valid **older snapshot** store (same shape, different `helpSource` hashes and
  an older article digest) still loads through the shape-only loader (API GET
  200), while promotion correctly rejects it as `STORE_SOURCE_MISMATCH`.
- Malformed shapes tested: `articles: []`, `null`, `{}`, string, missing;
  missing/invalid article entry fields; missing/object/null `events`; missing/
  invalid `counters`; invalid `policy`/`helpSource`/`reviewerOrder`; unknown/
  missing top-level fields; tampered decision note; false attestation; comment
  mismatch / non-object comment.
- API: each malformed shape → GET/POST **503 `help-review/storage-unavailable`,
  `reason:'store-invalid'`, `cache-control:no-store`**, no `mutation`, store
  bytes unchanged, no temp/backup file created.
- CLI: `queue` and `decide` against malformed stores exit **1** with
  `[STORE_INVALID]` and leave the store byte-identical.
- Loader never auto-creates/repairs a store; packaged seeding/template behavior
  is unchanged (W852 suite passes).

## 3. W857 repro after fix

`node scripts/audit/w857-new-surfaces-adversarial-repro.mjs` now exits 1. Its
F4 section prints **NOT REPRODUCED** for all three gaps (note, swapped seq,
non-ISO timestamp). The original W857 F5 block assumes the buggy 200 and
spreads `view.articles` from the now-503 reload response, so the unmodified
script throws `TypeError: view.articles is not iterable` while building its F5
report, before printing the F5 section (`w857-repro-after-fix.txt`). That crash
is in the audit repro's assertion code, not product code.

To confirm the remaining findings, a temporary copy of the repro (not committed;
deleted immediately after the run) guarded only that array spread. It printed
F4 as NOT REPRODUCED, F5 as NOT REPRODUCED (POST 503, mutation absent, saved
store unchanged) and still reproduced **F1, F2, F3, F6, F7**, exit code 1
(`w857-repro-after-fix-continued.txt`). The static trailer line "7 findings
reproduced" is printed by the original script regardless; the exit code and
per-finding checks are authoritative. No W857 file was modified.

**Residual:** F1/F2 (Medium, w860), F3/F6/F7 (w861), plus lower-severity
observations from W857 — not in this worker's scope. F4/F5 are resolved with
the tests below. No full L4, no merge/push/PR.

## 4. Tests and evidence

| Command | Result | Evidence |
|---|---|---|
| `node --test --test-reporter=spec` on W862 + `help-review-api` + `help-review-promote` + `help-review-prep-cli` + `w852-help-review-packaged-store` + `w841-help-review-ui` + `w857-new-surfaces-adversarial-audit` | **95 tests, 95 pass, 0 fail, 0 skipped** | `relevant-suites.txt` |
| ↳ W838 API | 9 pass | same |
| ↳ W852 packaged store | 7 pass | same |
| ↳ W841 Help review UI | 28 pass | same |
| ↳ help-review promote | 14 pass | same |
| ↳ help-review prep/CLI | 12 pass | same |
| ↳ W857 audit suite (unchanged) | 17 pass | same |
| ↳ W862 new regression suite | 8 pass | same |
| `node scripts/audit/w857-new-surfaces-adversarial-repro.mjs` | exit 1: F4/F5 NOT REPRODUCED (F1/F2/F3 printed as reproduced before F5's assertion crash) | `w857-repro-after-fix.txt` |
| temporary guarded repro copy | exit 1: F4/F5 NOT REPRODUCED; F1/F2/F3/F6/F7 reproduced | `w857-repro-after-fix-continued.txt` |
| `node --check` on both scripts + new test | clean | run log |
| `git diff --check` | clean | run log |
| `node scripts/secret-scan.mjs` | passed, 0 findings | `secret-scan.txt` |
| real `docs/help/shall-help.v1.json` / review store / prep hashes | unchanged (`0258c2a9…`, `ce055f51…`, `0efab6de…`; full in `summary.json`) | `summary.json` |

## 5. Limits

- All fixtures synthetic in temp dirs; no real human decision was recorded and
  the real review store still has 0 events / 0 decisions / 18 critical pending.
- No new browser/Playwright run; UI suite was rerun as-is (28 pass).
- No independent re-audit of the new validation beyond the focused W862 tests
  and the unchanged W857 suite. A reviewer should still examine ordering
  semantics (contiguity/counters) before treating the store as a tamper-proof
  append-only log — it is a local-evidence trust boundary, not authentication.
- F1/F2/F3/F6/F7 remain intentionally unfixed here (w860/w861).
