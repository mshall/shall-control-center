# V5 Product Intelligence — manual snapshots, diffs, price history and backlog linkage

**Status:** BUILT + scoped unit tests and package tests passing; API/UI wiring handed off below; not merged.

**Scope (exclusive):**
- `packages/shall-product/src/productIntelligence.js`
- `packages/shall-product/test/productIntelligence.test.js`
- `docs/implementation/workstreams/product-intel.md`

**Gap addressed:** V5 Product Intelligence was manual, source-bound observations plus a reviewable
opportunity backlog, but had no way to compare recorded observations over time, no price history /
change summary, no explicit manual refresh receipt and no read model that joined observations to
backlog decisions. This increment adds those services **without network calls, without a
scheduler/watcher, without a price refresh, without currency conversion, without automatic work and
without a schema migration**. Existing `addSource` / `addObservation` / review / opportunity /
`summary` / `landscape` behaviour and shapes are unchanged apart from additive observation fields
described below.

## 1. New exports

```js
PI_COLLECTION_METHODS = ['manual_check', 'owner_upload', 'owner_note', 'other'] // default manual_check
PI_SNAPSHOT_ENVELOPE   = 'shall_product_intel_snapshot_v1'
PI_MAX_SNAPSHOT_ITEMS  = 500
```

## 2. `recordSnapshot(input)` — explicit manual refresh / collector receipt

```js
const receipt = svc.recordSnapshot({
  projectId: 'p1',
  sourceId: 'pis_...',                       // must belong to projectId
  observedAt: '2026-12-21T10:00:00Z',        // optional; defaults to now; normalised ISO
  method: 'manual_check',                    // PI_COLLECTION_METHODS
  collectedBy: 'owner',                      // text <= 160, defaults owner
  observations: [{                           // non-empty array, 1..500
    trackKey: 'acme-pro-monthly',            // required, unique in snapshot, <= 160 characters
    competitor: 'Acme', category: 'pricing', // category uses PI_OBSERVATION_CATEGORIES
    statement: 'Acme Pro is $12/month',      // required, <= 6000
    evidenceExcerpt: 'Pricing page excerpt', // optional, <= 6000; stored as the human excerpt
    priceAmount: 12, priceCurrency: 'USD', pricePeriod: 'month', // currency normalised uppercase
    market: 'Egypt',                         // optional; defaults to source.market as before
    confidence: 0.6,                         // 0..1, default 0.5
  }],
});
```

- A **snapshot is the caller's complete set of tracked observations for one source at one
  `observedAt` instant**. Items are matched across snapshots only by `trackKey`; keys absent from
  the new snapshot are `removed`, new keys are `added`, same key with any changed snapshot field is
  `changed`. No fuzzy matching, no implicit key derivation and no merging of partial snapshots.
- All validation runs before any insert. Inserts happen inside one SQLite `SAVEPOINT` and roll back
  on error; a malformed row never leaves a partial snapshot. Empty snapshots are rejected (see
  Limits).
- **Deterministic identity:** `snapshotId = 'pisnap_' + sha256(['shall-product-intel-snapshot-v1',
  projectId, sourceId, observedAt].join('\u0000')).slice(0,24)`, and each observation id is
  `'pio_' + sha256(['shall-product-intel-observation-v1', snapshotId, trackKey].join('\u0000'))
  .slice(0,24)`. Replaying the same snapshot (including after review state changed) inserts
  nothing and returns the same ids with `replay: true, inserted: 0, existing: n`. Reusing the same
  `(projectId, sourceId, observedAt)` identity with different item content / method / collectedBy
  throws `snapshot already recorded with different values` and writes nothing.
- `previous` is the recorded snapshot of the same source with the greatest `observedAt` earlier
  than this snapshot (not necessarily the last inserted; backfilling an earlier timestamp works).
  `removed`/`unchanged` are computed against that snapshot only. There is no prior snapshot for
  the first snapshot, so its items count as `added`.
- Receipt shape (also returned on replay):

```js
{
  snapshotId, projectId, sourceId, observedAt, recordedAt,
  collectionMethod, collectedBy, itemCount, digest, observationIds, trackKeys,
  replay, inserted, existing,
  previous: { snapshotId, sourceId, observedAt, ... } | null,
  counts: { added, removed, changed, unchanged },
  changedFields, added, removed, changed, unchanged, priceChanges,
  identical, beforeCount, afterCount, items, note,
}
```

`items` are the stored observation views for this snapshot, sorted by `trackKey`.

## 3. `listSnapshots({ projectId, sourceId?, includeItems? })`

Returns `{ projectId, generatedAt, snapshots: [...], total, note }` ordered by `observedAt` oldest →
newest (then `sourceId`, `snapshotId`). Each summary has
`snapshotId, projectId, sourceId, observedAt, recordedAt, collectionMethod, collectedBy, itemCount,
digest, observationIds, trackKeys`. `includeItems: true` adds `items` (full observation views).
A missing/other-project `sourceId` throws `source not found in the explicit project`; a missing
`projectId` throws `project not found`.

## 4. `snapshotDiff({ projectId, sourceId, fromSnapshotId?, toSnapshotId? })` and `diffSnapshots(before, after)`

- `snapshotDiff` defaults `to` to the latest snapshot for the source and `from` to the chronologically
  previous snapshot (`from: null` when only one snapshot exists, so all items are `added`). Explicit
  ids must belong to the explicit project and source; `from` must not be newer than `to`; a source
  with no recorded snapshots throws `no recorded snapshots for this source`.
- `diffSnapshots(before, after)` is the pure/in-memory variant taking two arrays of items keyed by
  `trackKey` (falls back to `id`); it validates arrays, duplicate keys and missing keys. It also
  normalises `priceCurrency` to uppercase for comparison.
- Compared fields (`changedFields` keys, fixed order):
  `competitor, category, statement, evidenceExcerpt, priceAmount, priceCurrency, pricePeriod,
  market, confidence`. `verificationStatus` / review metadata are deliberately excluded: review is
  not an observed market change (snapshot items do include current `verificationStatus` on views).
- Diff body:

```js
{
  added: [item], removed: [item], unchanged: [item],   // projected snapshot items, sorted by trackKey
  changed: [{ trackKey, fields: ['priceAmount', ...],
              changes: { priceAmount: { from: 10, to: 12 }, ... },
              before: item, after: item, priceChange }],
  counts: { added, removed, changed, unchanged },
  changedFields: { competitor: 0, category: 0, statement: 0, evidenceExcerpt: 0,
                   priceAmount: 0, priceCurrency: 0, pricePeriod: 0, market: 0, confidence: 0 },
  priceChanges: [{ trackKey, observationIdBefore, observationIdAfter, before, after,
                   from: { amount, currency, period }, to: { amount, currency, period },
                   amountDelta, percentChange, currencyChanged, periodChanged, appeared, disappeared }],
  identical, beforeCount, afterCount, note,
}
```

`identical` is true only when there are no added, removed or changed entries (unchanged entries may
be present). `priceChange` is null unless one of `priceAmount/priceCurrency/pricePeriod` changed.
`amountDelta` / `percentChange` are calculated **only** when both amounts are numeric **and** the
currency is unchanged; otherwise they are `null` (no FX conversion is implied). Period-only changes
with the same amount report `amountDelta: 0`. `appeared` / `disappeared` cover null↔numeric price.

Snapshot items in a diff are projected to
`{ trackKey, observationId, snapshotId, observedAt, competitor, category, statement, evidenceExcerpt,
priceAmount, priceCurrency, pricePeriod, market, confidence }`.

## 5. `priceHistory({ projectId, sourceId?, trackKey?, competitor?, from?, to? })`

Returns `{ projectId, generatedAt, filters, tracks, totals, note }`.

- Snapshots considered are the project's recorded snapshots (optionally by source) whose
  `observedAt` is inside inclusive `[from, to]`; `trackKey` is an exact match and `competitor` is an
  exact match on the recorded value at that snapshot.
- `tracks` are grouped by `(sourceId, trackKey)`, sorted by `sourceId` then `trackKey`. Only tracks
  with at least one recorded price anywhere in their snapshot history are returned (non-priced
  feature tracks belong in `changeSummary`).
- Each track: `sourceId, trackKey, observationCount, firstObservedAt, lastObservedAt,
  latestObservationId, latest: {observationId, observedAt, competitor, category, statement,
  priceAmount, priceCurrency, pricePeriod, verificationStatus}, currentPrice: {amount, currency,
  period}|null, points, priceChanges`.
- Each point: `observationId, snapshotId, sourceId, observedAt, recordedAt, category, statement,
  evidenceExcerpt, competitor, market, confidence, priceAmount, priceCurrency, pricePeriod,
  verificationStatus, changedFields, priceChange`. Points are ordered by `observedAt` ascending
  (then observation id); insertion order of calls does not matter.
- `changedFields` / `priceChange` on a point are relative to the **previous recorded snapshot for
  the same source** (full history). A window filters which points are returned; it does not
  recompute change annotations from a window-local baseline.
- `track.priceChanges` only covers points returned in the window. `totals`:
  `{ tracks, points, priceChanges, priceIncreases, priceDecreases, currencyChanges, periodChanges,
  appeared, disappeared }`.
- Validation: ISO `from`/`to`, `from <= to`, `trackKey`/`competitor` text limits, project/source
  ownership. `projectId` is always validated; another project returns empty tracks.

## 6. `changeSummary({ projectId, sourceId?, trackKey?, competitor?, from?, to? })`

Returns `{ projectId, generatedAt, filters, snapshots: {included, baselines}, counts, byField,
price: {changes, increases, decreases, currencyChanges, periodChanges, appeared, disappeared},
events, latest, note }`.

- For every included snapshot (selected by source filters and inclusive `observedAt` window) the
  diff against the immediately preceding recorded snapshot of the same source is computed. If the
  prior snapshot exists outside the `from` window it is still the baseline; a window selects which
  snapshot diffs are counted, not the baseline. A snapshot with no earlier snapshot for its source
  is flagged `baseline: true` and its items count as `added`.
- `counts` sums the filtered diff counts. `byField` counts changed items per compared field.
  `price` counters are derived from filtered changed entries' `priceChange` (currency/period null
  transitions count as changes; increases/decreases only with unchanged currency and both numeric
  amounts).
- `events` is chronological: `{ snapshotId, sourceId, observedAt, recordedAt, baseline, counts,
  changedFields, priceChangeCount, added: [trackKey...], removed: [trackKey...], changed:
  [{trackKey, fields}] }`; `latest` is the last event or null.
- Optional `trackKey` / `competitor` filters restrict which diff entries are counted (removed uses
  the previous item, added/unchanged the new item, changed matches either side); empty result is
  valid and returns zero counts.
- `from`/`to` and filters follow the same validation as `priceHistory`.

## 7. `backlogLinkage({ projectId, sourceId?, trackKey? })` — read-only decisions linkage

Returns `{ projectId, generatedAt, filters, tracks, direct, unlinkedOpportunities, totals, note }`.

- `tracks` groups every tracked observation (across all snapshots of the project, optionally
  filtered by source/trackKey) by `(sourceId, trackKey)`, sorted by sourceId then trackKey. Each
  track has `observations: [{observationId, snapshotId, observedAt, competitor, category, statement,
  priceAmount, priceCurrency, pricePeriod, verificationStatus, linkedOpportunityIds}]` in
  chronological order, `opportunities` (full opportunity views explicitly linked to any of those
  observation ids), `linkedOpportunityIds`, `latestObservationId`, `decisionCounts: {proposed,
  reviewing, accepted, rejected, archived}` and `latestDecision: {opportunityId, status,
  ownerDecision, decidedBy, decidedAt}|null` (latest by `decidedAt`).
- `direct` lists legacy untracked (`addObservation`) observations that have explicit linked
  opportunities, with `observations`-style fields plus `opportunities` / `linkedOpportunityIds`.
  It is empty when a `trackKey` filter is supplied.
- `unlinkedOpportunities` lists project opportunities with no `observationId` (not created by any
  observation). `totals`: `{ tracks, trackedObservations, directObservations, linkedOpportunities,
  unlinkedOpportunities, opportunities }`.
- This is a pure read model: it **never creates opportunities, work items or mandatory work**.
  Existing `createOpportunity({ observationId })` remains the only way to link an observation and
  `decideOpportunity` remains the only decision path. Accepted/rejected decisions stay owner
  decisions, not execution instructions.

## 8. `capabilities()`

Returns `{ manualOnly: true, networkCalls: false, scheduler: false, automaticWork: false,
snapshotDiff: true, priceHistory: true, changeSummary: true, backlogLinkage: true,
snapshotMetadataStorage, collectionMethods, note }`. This is an explicit, testable capability
boundary; no code path in the service imports or calls the network.

## 9. Storage, provenance and backward compatibility (no migration)

- Migration `0032_product_intelligence` is untouched. Snapshots reuse `product_observations` and
  the existing `product_sources` / `product_opportunities` tables.
- Snapshot rows keep `source_id` = the explicit source; `trackKey`, `observedAt`, `snapshotId`,
  `collectionMethod` and `collectedBy` live in a versioned JSON envelope stored in the existing
  `evidence_excerpt` text column:

```json
{"__shallProductIntelSnapshot":"shall_product_intel_snapshot_v1","note":"Pricing page excerpt",
 "snapshotId":"pisnap_...","trackKey":"acme-pro-monthly","observedAt":"2026-12-21T10:00:00.000Z",
 "collectionMethod":"manual_check","collectedBy":"owner"}
```

- The service `#obsView` decodes the envelope, so API callers still see the human text in
  `evidenceExcerpt` and also receive additive fields:
  `trackKey, snapshotId, observedAt, collectionMethod` and
  `provenance: { mode: 'snapshot', snapshotId, trackKey, observedAt, collectionMethod, collectedBy }`.
  Legacy/manual rows are unchanged in storage and expose `provenance.mode = 'manual'` with null
  snapshot fields. `created_by` stays `'owner'`; `collectedBy` is the caller-declared provenance
  label, not authentication. Review changes (`reviewObservation`) only update review fields and do
  not disturb the envelope or snapshot identity.
- **Raw SQL/export readers of `evidence_excerpt` will see the JSON envelope for snapshot rows** —
  the documented compatibility trade-off for avoiding a migration. The view decodes it; a future
  migration may move these fields to dedicated columns. Note text is capped at 6000 characters; the
  stored JSON envelope can be longer than 6000 bytes.
- Snapshot observations still count in existing `listObservations`, `summary` and `landscape`
  (they are observations). `addObservation` remains untracked and point-in-time: it never
  participates in snapshots, diffs or price history, but can link opportunities and appears in
  `backlogLinkage.direct`. Existing `summary` / `landscape` still use their 500-row list limits;
  the new snapshot/history methods read all project observation rows and decode envelopes in JS
  (no new index; fine for local-scale data).

## 10. Handoff: API wiring (`apps/local-runtime/src/app.js`)

Add beside the existing product-intelligence routes (all errors plain `Error`, compatible with
`productError`; `projectId` is required by the service and missing it yields `project not found`):

```js
app.post('/api/v1/product-intelligence/snapshots', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  try { return c.json(productIntelligence.recordSnapshot(body), 201); } catch (error) { return productError(c, error); }
});
app.get('/api/v1/product-intelligence/snapshots', (c) => {
  try { return c.json(productIntelligence.listSnapshots({
    projectId: c.req.query('projectId') ?? null,
    sourceId: c.req.query('sourceId') ?? null,
    includeItems: c.req.query('includeItems') === 'true',
  })); } catch (error) { return productError(c, error); }
});
app.get('/api/v1/product-intelligence/snapshot-diff', (c) => {
  try { return c.json(productIntelligence.snapshotDiff({
    projectId: c.req.query('projectId') ?? null, sourceId: c.req.query('sourceId') ?? null,
    fromSnapshotId: c.req.query('fromSnapshotId') ?? null, toSnapshotId: c.req.query('toSnapshotId') ?? null,
  })); } catch (error) { return productError(c, error); }
});
app.get('/api/v1/product-intelligence/price-history', (c) => {
  try { return c.json(productIntelligence.priceHistory({
    projectId: c.req.query('projectId') ?? null, sourceId: c.req.query('sourceId') ?? null,
    trackKey: c.req.query('trackKey') ?? null, competitor: c.req.query('competitor') ?? null,
    from: c.req.query('from') ?? null, to: c.req.query('to') ?? null,
  })); } catch (error) { return productError(c, error); }
});
app.get('/api/v1/product-intelligence/change-summary', (c) => {
  try { return c.json(productIntelligence.changeSummary({
    projectId: c.req.query('projectId') ?? null, sourceId: c.req.query('sourceId') ?? null,
    trackKey: c.req.query('trackKey') ?? null, competitor: c.req.query('competitor') ?? null,
    from: c.req.query('from') ?? null, to: c.req.query('to') ?? null,
  })); } catch (error) { return productError(c, error); }
});
app.get('/api/v1/product-intelligence/backlog-linkage', (c) => {
  try { return c.json(productIntelligence.backlogLinkage({
    projectId: c.req.query('projectId') ?? null, sourceId: c.req.query('sourceId') ?? null,
    trackKey: c.req.query('trackKey') ?? null,
  })); } catch (error) { return productError(c, error); }
});
// Optional: GET .../capabilities -> productIntelligence.capabilities()
```

- Existing `GET /api/v1/product-intelligence/observations` already returns the additive fields
  automatically (no route change needed); existing UI ignores them.
- Suggested API tests after wiring: POST a snapshot, GET snapshots/diff/history/summary/linkage;
  assert project isolation (`p2` sees zero), 400 on empty observations/bad category, replay
  `inserted: 0`, conflict 400, and no network/scheduler side effects.

## 11. Handoff: UI wiring (`apps/local-runtime/src/v3-client.js`)

- Add a **Record snapshot** modal: source selector, observed time, method (`manual_check` etc.),
  collectedBy, and an editable multi-row list seeded from the latest snapshot
  (`GET .../snapshots?projectId=&sourceId=&includeItems=true`, last entry) or blank rows. Each row
  collects `trackKey`, competitor, category, statement, evidence excerpt, price amount/currency/
  period, confidence; POST to `.../snapshots`. Show the returned receipt counts
  (added/removed/changed/unchanged), replay flag, previous snapshot and changed fields. Label it
  manual and source-bound; do not present it as a live refresh or network fetch.
- Add a **Snapshot history / changes** panel per source using `listSnapshots` and `snapshotDiff`
  (default latest-vs-previous; allow choosing from/to by snapshot id). Render `added`, `removed`,
  `changed` fields (`priceAmount` old→new, `category`, `statement`, ...) and `unchanged` counts;
  show `identical` / "no changes recorded" when counts are zero. Show currency/period changes
  without any converted value, and "—" for null `amountDelta`/`percentChange`.
- Add a **Price history** table/chart per track from `priceHistory` (observedAt, price, currency,
  period, change badges, currency/period changes) using observedAt order; render null price as
  "no price recorded", never 0. Show `changeSummary.price` counters and per-snapshot event list;
  field filters (`trackKey`, `competitor`, `from`, `to`) map to query params.
- In the Product Intelligence observation cards, show a snapshot badge from `o.snapshotId` plus
  `trackKey`/`observedAt` when present, and keep plain manual observations labelled manual.
  `evidenceExcerpt` is already decoded by the service API.
- Add a read-only **Backlog linkage** section using `backlogLinkage`: per-track observations and
  linked opportunities with decision badges/latest owner decision, unlinked opportunities and
  direct manual links. Never add buttons that create work items from this view; keep the existing
  explicit `createOpportunity` / `decideOpportunity` flows as the only mutation paths.
- Existing UI continues to work without wiring because all new fields/endpoints are additive.

## 12. Tests run

From this worker worktree on Node v24.15.0:

- `node --test packages/shall-product/test/productIntelligence.test.js` → **9 tests, 9 pass**
  (2 original tests unchanged + 7 new): snapshot provenance / deterministic ids / replay /
  conflict / validation / project-source isolation; recorded snapshot diff (added, removed,
  changed price/category/statement, unchanged, ordering); no-change receipts and
  currency/period/appear/disappear/increase/decrease semantics without FX; price history and
  change summary with out-of-order insertion and observedAt ordering, windows/filters, validation
  and project isolation; backlog linkage with linked, direct and unlinked opportunities and owner
  decisions while `work_items`/observation counts stay unchanged; pure `diffSnapshots` validation
  and currency normalisation; capabilities + stubbed `fetch` asserting zero network calls.
- `npm test --workspace=@shall/shall-product` → **122 tests, 122 pass, 0 fail** (package run).
- `node --test apps/local-runtime/test/v5-product-intelligence-api.test.js` (pre-existing API test,
  not edited) → **1 test, 1 pass**.

Not run here: full workspace test suite, new API route tests, browser/UI tests (API/UI wiring is
handed off, not edited in this scope).

## 13. Limits / follow-ups

- **Manual only, no observation:** `observedAt`, `collectedBy` and `method` are caller supplied and
  not independently verified; no scraping, network collection, currentness check, price fetch,
  currency conversion, watcher/scheduler or reliability re-scoring. `capabilities()` states this.
- **No auto work / no linkage mutation:** snapshots, diffs, history, summaries and linkage are
  read-only derivations; opportunities are still explicit owner/API creations with optional
  `observationId`, decisions require owner rationale for accept/reject, and no work item is created.
- **Snapshot completeness is the caller's claim:** a snapshot is treated as the complete tracked
  set for that source. Submitting a subset marks omitted previous keys `removed`; submitting the
  same content at a new `observedAt` records a no-change check (`unchanged: n`, `identical: true`).
  Empty snapshots are rejected (`observations must be a non-empty array`), so total removal of all
  tracked items cannot be recorded until at least one item remains.
- **Backfill and receipts:** history order is by `observedAt`, not insertion order. Receipts are
  derived (not stored); recording an earlier snapshot later can change which snapshot is the
  "previous" baseline for an already-recorded later snapshot. If receipts must be immutable, a
  follow-up ledger/migration is needed. In normal chronological recording the receipt matches
  `snapshotDiff`.
- **Identity:** `trackKey` is caller-defined; renaming it looks like remove+add. Same
  `(project, source, observedAt)` cannot be reused with different content/method/collectedBy
  (conflict error). Correction means recording a new `observedAt`.
- **Untracked manual rows:** observations created with `addObservation` are not retroactively
  included in snapshots/history; re-record them via `recordSnapshot` if they should be tracked.
- **Storage trade-off:** snapshot metadata lives in `evidence_excerpt` JSON, so raw SQL/export
  readers see JSON for snapshot rows; service/API views decode it. No migration or new index was
  added; new methods scan project observations and decode envelopes in JS. Existing `summary` /
  `landscape` / `listObservations` retain their 500-row limits.
- **Comparison semantics:** only the fixed field set listed in §4 is compared; `verificationStatus`
  review state is not a market change. Price deltas/percentages require numeric amounts in the
  same currency; no FX or inflation adjustment. `priceHistory` omits tracks that never recorded a
  price. Windows filter display counts/points while change annotations use the full prior recorded
  history. `competitor` filters are exact strings; no aliasing/normalisation.
- **No API/UI code in this scope:** until routes/modals above are added, the new capability is only
  reachable through the service (unit tests/scripts); existing UI ignores the additive fields.
