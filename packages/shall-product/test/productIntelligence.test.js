import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { ProductIntelligenceService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Product intel project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');`);
  return db;
}
const source = (projectId = 'p1') => ({ projectId, url: 'https://example.invalid/public-pricing', title: 'Public pricing page', publisher: 'Synthetic Publisher', sourceType: 'pricing_page', retrievedAt: '2026-12-20T10:00:00.000Z', publishedAt: '2026-12-19T10:00:00.000Z', market: 'Egypt', currency: 'USD', reliability: 'medium' });

test('product intelligence sources require URLs/dates and observations preserve source evidence and verification state', () => {
  const svc = new ProductIntelligenceService(setup());
  const s = svc.addSource(source());
  assert.equal(s.url, 'https://example.invalid/public-pricing'); assert.equal(s.market, 'Egypt'); assert.equal(s.reliability, 'medium');
  assert.throws(() => svc.addSource(source()), /already recorded/);
  assert.throws(() => svc.addSource({ ...source(), url: 'not-a-url' }), /http\(s\) URL/);
  assert.throws(() => svc.addSource({ ...source(), url: 'ftp://example.invalid/x', projectId: 'p2' }), /http\(s\) URL/);
  assert.throws(() => svc.addSource({ ...source(), sourceType: 'made_up', projectId: 'p2' }), /invalid source type/);
  const obs = svc.addObservation({ sourceId: s.id, competitor: 'Synthetic Competitor', category: 'pricing', statement: 'Public pricing is $10/month', evidenceExcerpt: 'Public pricing page excerpt', priceAmount: 10, priceCurrency: 'USD', pricePeriod: 'month', confidence: 0.6 });
  assert.equal(obs.verificationStatus, 'unverified'); assert.equal(obs.priceAmount, 10); assert.equal(obs.priceCurrency, 'USD'); assert.equal(obs.market, 'Egypt');
  assert.throws(() => svc.addObservation({ sourceId: s.id, category: 'pricing', statement: 'No currency', priceAmount: 10 }), /priceCurrency is required/);
  assert.throws(() => svc.addObservation({ sourceId: s.id, category: 'bad', statement: 'x' }), /invalid observation category/);
  assert.throws(() => svc.addObservation({ sourceId: s.id, category: 'feature', statement: 'x', confidence: 2 }), /confidence/);
  assert.throws(() => svc.addObservation({ sourceId: s.id, projectId: 'p2', category: 'feature', statement: 'x' }), /explicit project/);
  const reviewed = svc.reviewObservation(obs.id, { verificationStatus: 'reviewed', reviewedBy: 'owner' });
  assert.equal(reviewed.verificationStatus, 'reviewed'); assert.equal(reviewed.reviewedBy, 'owner'); assert.ok(reviewed.reviewedAt);
  assert.equal(svc.listObservations({ projectId: 'p1', verificationStatus: 'reviewed' }).length, 1);
  assert.equal(svc.listObservations({ projectId: 'p2' }).length, 0);
});

test('product opportunities stay reviewable and never become mandatory work automatically', () => {
  const svc = new ProductIntelligenceService(setup());
  const s = svc.addSource(source());
  const obs = svc.addObservation({ sourceId: s.id, competitor: 'Synthetic Competitor', category: 'complaint', statement: 'Synthetic public complaint', evidenceExcerpt: 'Public review excerpt', confidence: 0.5 });
  const opp = svc.createOpportunity({ projectId: 'p1', observationId: obs.id, title: 'Improve onboarding clarity', rationale: 'Synthetic public complaints mention unclear onboarding', proposedExperiment: 'Five synthetic walkthrough observations' });
  assert.equal(opp.status, 'proposed'); assert.equal(opp.observationId, obs.id);
  assert.equal(svc.listOpportunities({ projectId: 'p1' }).length, 1); assert.equal(svc.listOpportunities({ projectId: 'p2' }).length, 0);
  assert.throws(() => svc.createOpportunity({ projectId: 'p2', observationId: obs.id, title: 'Bad project', rationale: 'x' }), /observation not found/);
  assert.throws(() => svc.decideOpportunity(opp.id, { status: 'accepted' }), /ownerDecision/);
  assert.throws(() => svc.decideOpportunity(opp.id, { status: 'made_up' }), /invalid opportunity status/);
  const accepted = svc.decideOpportunity(opp.id, { status: 'accepted', ownerDecision: 'Worth a small synthetic validation experiment only', decidedBy: 'owner' });
  assert.equal(accepted.status, 'accepted'); assert.equal(accepted.ownerDecision, 'Worth a small synthetic validation experiment only'); assert.ok(accepted.decidedAt);
  assert.match(svc.summary({ projectId: 'p1' }).note, /never become mandatory work/);
  const landscape = svc.landscape({ projectId: 'p1' });
  assert.equal(landscape.sources.length, 1); assert.equal(landscape.sources[0].observationCount, 1);
  assert.equal(landscape.competitors['Synthetic Competitor'].length, 1);
  assert.match(landscape.note, /missing evidence is not proof of absence/);
  const sum = svc.summary({ projectId: 'p1' });
  assert.equal(sum.sources, 1); assert.equal(sum.observations, 1); assert.equal(sum.byOpportunityStatus.accepted, 1);
  assert.throws(() => svc.summary({ projectId: 'missing' }), /project not found/);
});

const obsFor = (trackKey, overrides = {}) => ({
  trackKey, competitor: 'Synthetic Competitor', category: 'pricing', statement: `Synthetic ${trackKey} statement`,
  evidenceExcerpt: `Synthetic ${trackKey} excerpt`, priceAmount: 10, priceCurrency: 'USD', pricePeriod: 'month', confidence: 0.6, ...overrides,
});

test('manual snapshots store source-bound provenance, deterministic ids and idempotent receipts', () => {
  const db = setup(); const svc = new ProductIntelligenceService(db);
  const s = svc.addSource(source());
  const observedAt = '2026-12-21T10:00:00Z';
  const input = {
    projectId: 'p1', sourceId: s.id, observedAt, method: 'owner_upload', collectedBy: 'Synthetic Owner',
    observations: [obsFor('pro', { statement: 'Pro is $10/month' }), obsFor('team', { statement: 'Team is $30/month', priceAmount: 30 })],
  };
  const receipt = svc.recordSnapshot(input);
  assert.equal(receipt.replay, false); assert.equal(receipt.inserted, 2); assert.equal(receipt.existing, 0);
  assert.equal(receipt.itemCount, 2); assert.match(receipt.snapshotId, /^pisnap_[0-9a-f]{24}$/);
  assert.equal(receipt.observedAt, '2026-12-21T10:00:00.000Z'); assert.equal(receipt.collectionMethod, 'owner_upload'); assert.equal(receipt.collectedBy, 'Synthetic Owner');
  assert.equal(receipt.previous, null); assert.equal(receipt.identical, false);
  assert.deepEqual(receipt.counts, { added: 2, removed: 0, changed: 0, unchanged: 0 });
  assert.deepEqual(receipt.trackKeys, ['pro', 'team']);
  assert.equal(receipt.observationIds.length, 2);
  assert.equal(receipt.items.length, 2);

  const observations = svc.listObservations({ projectId: 'p1' });
  assert.equal(observations.length, 2);
  const pro = observations.find((o) => o.trackKey === 'pro');
  assert.equal(pro.snapshotId, receipt.snapshotId); assert.equal(pro.observedAt, '2026-12-21T10:00:00.000Z');
  assert.equal(pro.evidenceExcerpt, 'Synthetic pro excerpt'); assert.equal(pro.sourceId, s.id); assert.equal(pro.verificationStatus, 'unverified');
  assert.equal(pro.provenance.mode, 'snapshot'); assert.equal(pro.provenance.collectionMethod, 'owner_upload');
  assert.equal(pro.provenance.collectedBy, 'Synthetic Owner'); assert.equal(pro.provenance.trackKey, 'pro');
  const manual = svc.addObservation({ sourceId: s.id, category: 'feature', statement: 'Plain manual observation', evidenceExcerpt: 'Plain excerpt' });
  assert.equal(manual.provenance.mode, 'manual'); assert.equal(manual.trackKey, null); assert.equal(manual.evidenceExcerpt, 'Plain excerpt');
  const raw = db.prepare('SELECT evidence_excerpt FROM product_observations WHERE id = ?').get(pro.id);
  assert.match(raw.evidence_excerpt, /__shallProductIntelSnapshot/);
  assert.equal(JSON.parse(raw.evidence_excerpt).note, 'Synthetic pro excerpt');

  // A reviewer changing verification state must not break snapshot replay/idempotency.
  svc.reviewObservation(pro.id, { verificationStatus: 'reviewed', reviewedBy: 'owner' });
  const replay = svc.recordSnapshot({ ...input, observedAt: '2026-12-21T10:00:00.000Z' });
  assert.equal(replay.replay, true); assert.equal(replay.inserted, 0); assert.equal(replay.existing, 2);
  assert.equal(replay.snapshotId, receipt.snapshotId); assert.deepEqual(replay.observationIds, receipt.observationIds);
  assert.equal(svc.listObservations({ projectId: 'p1' }).length, 3);

  // The same (project, source, observedAt) identity cannot be reused with different content.
  assert.throws(() => svc.recordSnapshot({ ...input, observations: [{ ...input.observations[0], priceAmount: 11 }, input.observations[1]] }), /snapshot already recorded with different values/);
  assert.equal(svc.listObservations({ projectId: 'p1' }).length, 3);

  // Every validation runs before any insert: a bad item never leaves a partial snapshot behind.
  const invalid = [obsFor('pro'), { ...obsFor('bad'), category: 'made_up' }];
  assert.throws(() => svc.recordSnapshot({ ...input, observedAt: '2026-12-21T11:00:00Z', observations: invalid }), /invalid observation category/);
  assert.equal(svc.listObservations({ projectId: 'p1' }).length, 3);
  const later = { ...input, observedAt: '2026-12-21T11:00:00Z' };
  assert.throws(() => svc.recordSnapshot({ ...later, observations: [obsFor('pro'), obsFor('pro')] }), /duplicate trackKey/);
  assert.throws(() => svc.recordSnapshot({ ...later, observations: [] }), /non-empty array/);
  assert.throws(() => svc.recordSnapshot({ ...later, method: 'web_scrape' }), /invalid collection method/);
  assert.throws(() => svc.recordSnapshot({ ...later, observedAt: 'not-a-date', observations: [obsFor('x')] }), /observedAt must be an ISO timestamp/);
  assert.throws(() => svc.recordSnapshot({ ...later, observations: [obsFor('x', { priceCurrency: null })] }), /priceCurrency is required/);
  assert.throws(() => svc.recordSnapshot({ ...later, observations: [obsFor('x', { priceAmount: -1 })] }), /priceAmount/);
  assert.throws(() => svc.recordSnapshot({ ...later, observations: [obsFor('x', { confidence: 2 })] }), /confidence/);
  assert.throws(() => svc.recordSnapshot({ ...later, observations: [obsFor('')] }), /trackKey/);
  assert.throws(() => svc.recordSnapshot({ ...later, observedAt: 'not-a-date' , observations: [obsFor('x', { priceCurrency: null })] }), /observedAt must be an ISO timestamp/);
  assert.equal(svc.listObservations({ projectId: 'p1' }).length, 3);

  // Project and source isolation.
  const other = svc.addSource({ ...source('p2'), url: 'https://example.invalid/other-pricing' });
  assert.throws(() => svc.recordSnapshot({ ...later, projectId: 'p2' }), /source not found in the explicit project/);
  assert.throws(() => svc.recordSnapshot({ ...later, sourceId: other.id }), /source not found in the explicit project/);
  assert.throws(() => svc.recordSnapshot({ ...later, projectId: 'missing' }), /project not found/);
  assert.throws(() => svc.recordSnapshot({ ...later, sourceId: null }), /sourceId is required/);
  assert.equal(svc.listSnapshots({ projectId: 'p2' }).total, 0);
  assert.equal(svc.listSnapshots({ projectId: 'p1' }).total, 1);
  assert.throws(() => svc.listSnapshots({ projectId: 'p1', sourceId: other.id }), /source not found in the explicit project/);
  assert.throws(() => svc.listSnapshots(), /project not found/);
});

test('recorded snapshot diff reports added/removed/changed fields and unchanged items deterministically', () => {
  const svc = new ProductIntelligenceService(setup()); const s = svc.addSource(source());
  const at = (minute) => `2026-12-21T10:${String(minute).padStart(2, '0')}:00.000Z`;
  const a = svc.recordSnapshot({ projectId: 'p1', sourceId: s.id, observedAt: at(0), observations: [
    obsFor('pro', { statement: 'Pro is $10/month', priceAmount: 10 }),
    obsFor('team', { statement: 'Team is $30/month', priceAmount: 30 }),
    obsFor('sso', { category: 'feature', statement: 'SSO is included', priceAmount: null, priceCurrency: null, pricePeriod: null }),
    obsFor('legacy', { category: 'feature', statement: 'Legacy export exists', priceAmount: null, priceCurrency: null, pricePeriod: null }),
  ] });
  const b = svc.recordSnapshot({ projectId: 'p1', sourceId: s.id, observedAt: at(5), observations: [
    obsFor('pro', { statement: 'Pro is $12/month', priceAmount: 12 }),
    obsFor('team', { statement: 'Team is $30/month', priceAmount: 30 }),
    obsFor('sso', { category: 'technology', statement: 'SSO is included', priceAmount: null, priceCurrency: null, pricePeriod: null }),
    obsFor('enterprise', { statement: 'Enterprise is $99/month', priceAmount: 99 }),
  ] });
  assert.deepEqual(b.counts, { added: 1, removed: 1, changed: 2, unchanged: 1 });
  assert.deepEqual(b.trackKeys, ['enterprise', 'pro', 'sso', 'team']);
  assert.deepEqual(b.changed.map((c) => c.trackKey), ['pro', 'sso']);
  assert.deepEqual(b.changed[0].fields, ['statement', 'priceAmount']);
  assert.deepEqual(b.changed[0].changes.priceAmount, { from: 10, to: 12 });
  assert.deepEqual(b.changed[1].fields, ['category']);
  assert.deepEqual(b.added[0].trackKey, 'enterprise');
  assert.deepEqual(b.removed[0].trackKey, 'legacy');
  assert.deepEqual(b.added[0].observationId, b.observationIds[0]);
  assert.equal(b.priceChanges.length, 1);
  const proPrice = b.priceChanges[0];
  assert.equal(proPrice.trackKey, 'pro'); assert.equal(proPrice.amountDelta, 2); assert.equal(proPrice.percentChange, 20);
  assert.equal(proPrice.observationIdBefore, a.observationIds[1]);
  assert.equal(proPrice.observationIdAfter, b.observationIds[1]);
  assert.deepEqual(b.changedFields, { competitor: 0, category: 1, statement: 1, evidenceExcerpt: 0, priceAmount: 1, priceCurrency: 0, pricePeriod: 0, market: 0, confidence: 0 });

  const diff = svc.snapshotDiff({ projectId: 'p1', sourceId: s.id });
  assert.equal(diff.from.snapshotId, a.snapshotId); assert.equal(diff.to.snapshotId, b.snapshotId);
  assert.deepEqual(diff.counts, { added: 1, removed: 1, changed: 2, unchanged: 1 });
  assert.deepEqual(diff.added.map((i) => i.trackKey), ['enterprise']);
  assert.deepEqual(diff.removed.map((i) => i.trackKey), ['legacy']);
  assert.equal(diff.identical, false);
  const explicit = svc.snapshotDiff({ projectId: 'p1', sourceId: s.id, fromSnapshotId: a.snapshotId, toSnapshotId: b.snapshotId });
  assert.equal(explicit.from.snapshotId, a.snapshotId); assert.deepEqual(explicit.counts, diff.counts);
  const noChange = svc.snapshotDiff({ projectId: 'p1', sourceId: s.id, fromSnapshotId: a.snapshotId, toSnapshotId: a.snapshotId });
  assert.equal(noChange.identical, true); assert.deepEqual(noChange.counts, { added: 0, removed: 0, changed: 0, unchanged: 4 });
  assert.throws(() => svc.snapshotDiff({ projectId: 'p1', sourceId: s.id, fromSnapshotId: b.snapshotId, toSnapshotId: a.snapshotId }), /must not be newer/);
  assert.throws(() => svc.snapshotDiff({ projectId: 'p1', sourceId: s.id, fromSnapshotId: 'pisnap_missing', toSnapshotId: b.snapshotId }), /from snapshot not found in the explicit project/);
  assert.throws(() => svc.snapshotDiff({ projectId: 'p1', sourceId: s.id, toSnapshotId: 'pisnap_missing' }), /to snapshot not found in the explicit project/);

  const s2 = svc.addSource({ ...source(), url: 'https://example.invalid/second-pricing' });
  const c = svc.recordSnapshot({ projectId: 'p1', sourceId: s2.id, observedAt: at(10), observations: [obsFor('other', { priceAmount: 5 })] });
  assert.throws(() => svc.snapshotDiff({ projectId: 'p1', sourceId: s.id, fromSnapshotId: c.snapshotId, toSnapshotId: b.snapshotId }), /does not belong to the explicit source/);
  assert.throws(() => svc.snapshotDiff({ projectId: 'p1', sourceId: s2.id, fromSnapshotId: a.snapshotId }), /does not belong to the explicit source/);
  assert.throws(() => svc.snapshotDiff({ projectId: 'p2', sourceId: s.id }), /source not found in the explicit project/);
  assert.throws(() => svc.snapshotDiff({ projectId: 'missing', sourceId: s.id }), /project not found/);
  const baseline = svc.snapshotDiff({ projectId: 'p1', sourceId: s2.id });
  assert.equal(baseline.from, null); assert.deepEqual(baseline.counts, { added: 1, removed: 0, changed: 0, unchanged: 0 });
});

test('no-change receipts and price/currency/period changes never imply conversion', () => {
  const svc = new ProductIntelligenceService(setup()); const s = svc.addSource(source());
  const at = (day) => `2026-12-${String(day).padStart(2, '0')}T10:00:00.000Z`;
  const snap = (day, overrides = {}) => svc.recordSnapshot({ projectId: 'p1', sourceId: s.id, observedAt: at(day), observations: [obsFor('pro', { statement: 'Pro price', ...overrides })] });
  const first = snap(1, { priceAmount: 10, priceCurrency: 'usd', pricePeriod: 'month' });
  assert.equal(first.items[0].priceCurrency, 'USD');
  const same = snap(2, { priceAmount: 10, priceCurrency: 'USD', pricePeriod: 'month' });
  assert.deepEqual(same.counts, { added: 0, removed: 0, changed: 0, unchanged: 1 });
  assert.equal(same.identical, true); assert.equal(same.priceChanges.length, 0);
  assert.equal(same.previous.snapshotId, first.snapshotId);
  const afterNoChange = svc.snapshotDiff({ projectId: 'p1', sourceId: s.id, fromSnapshotId: first.snapshotId, toSnapshotId: same.snapshotId });
  assert.equal(afterNoChange.identical, true); assert.equal(afterNoChange.changed.length, 0);

  // Currency change: no amount delta or percent without an explicit conversion.
  const currency = snap(3, { priceAmount: 9, priceCurrency: 'EUR', pricePeriod: 'month' });
  assert.deepEqual(currency.counts, { added: 0, removed: 0, changed: 1, unchanged: 0 });
  assert.deepEqual(currency.changed[0].fields, ['priceAmount', 'priceCurrency']);
  const cur = currency.priceChanges[0];
  assert.equal(cur.currencyChanged, true); assert.equal(cur.amountDelta, null); assert.equal(cur.percentChange, null);
  assert.equal(cur.from.currency, 'USD'); assert.equal(cur.to.currency, 'EUR');

  const period = snap(4, { priceAmount: 9, priceCurrency: 'EUR', pricePeriod: 'year' });
  assert.deepEqual(period.changed[0].fields, ['pricePeriod']);
  const per = period.priceChanges[0];
  assert.equal(per.periodChanged, true); assert.equal(per.amountDelta, 0); assert.equal(per.percentChange, 0);

  const gone = snap(5, { priceAmount: null, priceCurrency: null, pricePeriod: null });
  assert.equal(gone.changed[0].priceChange.disappeared, true);
  assert.equal(gone.changed[0].priceChange.appeared, false);
  assert.equal(gone.changed[0].priceChange.amountDelta, null);

  const appeared = snap(6, { priceAmount: 20, priceCurrency: 'USD', pricePeriod: 'month' });
  assert.equal(appeared.changed[0].priceChange.appeared, true);
  assert.equal(appeared.changed[0].priceChange.amountDelta, null);
  assert.equal(appeared.changed[0].priceChange.percentChange, null);

  const up = snap(7, { priceAmount: 25, priceCurrency: 'USD', pricePeriod: 'month' });
  assert.equal(up.priceChanges[0].amountDelta, 5); assert.equal(up.priceChanges[0].percentChange, 25);
  const down = snap(8, { priceAmount: 20, priceCurrency: 'USD', pricePeriod: 'month' });
  assert.equal(down.priceChanges[0].amountDelta, -5); assert.equal(down.priceChanges[0].percentChange, -20);

  const summary = svc.changeSummary({ projectId: 'p1', trackKey: 'pro' });
  assert.equal(summary.snapshots.included, 8);
  assert.deepEqual(summary.price, { changes: 6, increases: 1, decreases: 1, currencyChanges: 3, periodChanges: 3, appeared: 1, disappeared: 1 });
  assert.deepEqual(summary.counts, { added: 1, removed: 0, changed: 6, unchanged: 1 });
  assert.equal(summary.byField.priceAmount, 5); assert.equal(summary.byField.priceCurrency, 3); assert.equal(summary.byField.pricePeriod, 3);
  assert.equal(summary.byField.statement, 0); assert.equal(summary.byField.category, 0);
});

test('price history and change summary order by observedAt, expose filters and keep provenance', () => {
  const db = setup(); const svc = new ProductIntelligenceService(db); const s = svc.addSource(source());
  const t = (hour) => `2026-12-21T${String(hour).padStart(2, '0')}:00:00.000Z`;
  const pro = (price, statement) => obsFor('pro', { competitor: 'Acme', statement, priceAmount: price, priceCurrency: 'USD', pricePeriod: 'month' });
  const team = obsFor('team', { competitor: 'Acme', statement: 'Team $30', priceAmount: 30, priceCurrency: 'USD', pricePeriod: 'month' });
  const sso = obsFor('sso', { competitor: 'Acme', category: 'feature', statement: 'SSO available', priceAmount: null, priceCurrency: null, pricePeriod: null });
  svc.recordSnapshot({ projectId: 'p1', sourceId: s.id, observedAt: t(10), observations: [pro(10, 'Pro $10'), team, sso] });
  const newest = svc.recordSnapshot({ projectId: 'p1', sourceId: s.id, observedAt: t(12), observations: [pro(12, 'Pro $12'), team, sso] });
  assert.deepEqual(newest.counts, { added: 0, removed: 0, changed: 1, unchanged: 2 });
  const middle = svc.recordSnapshot({ projectId: 'p1', sourceId: s.id, observedAt: t(11), observations: [pro(11, 'Pro $11'), team, sso] });
  // Backfilled timestamp compares with the chronologically earlier snapshot, not the last one recorded.
  assert.equal(middle.previous.observedAt, t(10));
  assert.deepEqual(middle.counts, { added: 0, removed: 0, changed: 1, unchanged: 2 });
  assert.equal(middle.changed[0].priceChange.amountDelta, 1);
  assert.equal(middle.changed[0].priceChange.percentChange, 10);
  const diff = svc.snapshotDiff({ projectId: 'p1', sourceId: s.id, fromSnapshotId: middle.snapshotId, toSnapshotId: newest.snapshotId });
  assert.equal(diff.changed[0].priceChange.amountDelta, 1);
  assert.equal(diff.changed[0].priceChange.percentChange, 9.090909);

  const list = svc.listSnapshots({ projectId: 'p1', sourceId: s.id });
  assert.deepEqual(list.snapshots.map((x) => x.observedAt), [t(10), t(11), t(12)]);
  assert.equal(list.total, 3);
  assert.equal(list.snapshots[0].itemCount, 3);
  assert.equal('items' in list.snapshots[0], false);
  const withItems = svc.listSnapshots({ projectId: 'p1', sourceId: s.id, includeItems: true });
  assert.equal(withItems.snapshots[1].items[0].trackKey, 'pro');

  const hist = svc.priceHistory({ projectId: 'p1' });
  assert.equal(hist.totals.tracks, 2); // team has a price; sso never priced is omitted
  assert.deepEqual(hist.tracks.map((x) => x.trackKey), ['pro', 'team']);
  const proTrack = hist.tracks[0];
  assert.deepEqual(proTrack.points.map((p) => p.observedAt), [t(10), t(11), t(12)]);
  assert.deepEqual(proTrack.points.map((p) => p.priceAmount), [10, 11, 12]);
  assert.deepEqual(proTrack.priceChanges.map((c) => c.percentChange), [10, 9.090909]);
  assert.deepEqual(proTrack.points.map((p) => p.changedFields), [[], ['statement', 'priceAmount'], ['statement', 'priceAmount']]);
  assert.deepEqual(proTrack.currentPrice, { amount: 12, currency: 'USD', period: 'month' });
  assert.equal(proTrack.latest.statement, 'Pro $12');
  assert.equal(proTrack.points[0].observationId, withItems.snapshots[0].items[0].id);
  assert.equal(proTrack.points[0].snapshotId, list.snapshots[0].snapshotId);
  assert.equal(proTrack.points[0].sourceId, s.id);
  assert.equal(hist.totals.priceChanges, 2); assert.equal(hist.totals.priceIncreases, 2); assert.equal(hist.totals.priceDecreases, 0);

  assert.deepEqual(svc.priceHistory({ projectId: 'p1', trackKey: 'team' }).tracks.map((x) => x.trackKey), ['team']);
  assert.equal(svc.priceHistory({ projectId: 'p1', trackKey: 'team' }).totals.priceChanges, 0);
  assert.equal(svc.priceHistory({ projectId: 'p1', competitor: 'Other' }).tracks.length, 0);
  const windowed = svc.priceHistory({ projectId: 'p1', trackKey: 'pro', from: t(11), to: t(11) });
  assert.equal(windowed.tracks[0].points.length, 1);
  assert.equal(windowed.tracks[0].points[0].priceAmount, 11);
  // Change annotations stay relative to the full recorded history even inside a window.
  assert.deepEqual(windowed.tracks[0].points[0].changedFields, ['statement', 'priceAmount']);

  const sum = svc.changeSummary({ projectId: 'p1' });
  assert.deepEqual(sum.snapshots, { included: 3, baselines: 1 });
  assert.deepEqual(sum.counts, { added: 3, removed: 0, changed: 2, unchanged: 4 });
  assert.equal(sum.price.changes, 2); assert.equal(sum.price.increases, 2);
  assert.equal(sum.byField.priceAmount, 2); assert.equal(sum.byField.statement, 2); assert.equal(sum.byField.category, 0);
  assert.deepEqual(sum.events.map((e) => e.baseline), [true, false, false]);
  assert.deepEqual(sum.events.map((e) => e.counts.added), [3, 0, 0]);
  const teamSum = svc.changeSummary({ projectId: 'p1', trackKey: 'team' });
  assert.deepEqual(teamSum.counts, { added: 1, removed: 0, changed: 0, unchanged: 2 });
  assert.equal(teamSum.price.changes, 0); assert.equal(teamSum.byField.statement, 0);
  assert.deepEqual(teamSum.events.map((e) => e.counts.unchanged), [0, 1, 1]);
  const windowSum = svc.changeSummary({ projectId: 'p1', from: t(12), to: t(12) });
  assert.deepEqual(windowSum.snapshots, { included: 1, baselines: 0 });
  assert.deepEqual(windowSum.counts, { added: 0, removed: 0, changed: 1, unchanged: 2 });

  assert.throws(() => svc.priceHistory({ projectId: 'p1', from: 'not-a-date' }), /from must be an ISO timestamp/);
  assert.throws(() => svc.priceHistory({ projectId: 'p1', from: t(12), to: t(10) }), /from must not be after to/);
  assert.throws(() => svc.changeSummary({ projectId: 'p1', to: 'nope' }), /to must be an ISO timestamp/);
  assert.throws(() => svc.priceHistory({ projectId: 'missing' }), /project not found/);
  assert.throws(() => svc.priceHistory({ projectId: 'p1', sourceId: 'pis_missing' }), /source not found in the explicit project/);
  assert.equal(svc.priceHistory({ projectId: 'p2' }).tracks.length, 0);
  const otherSummary = svc.changeSummary({ projectId: 'p2' });
  assert.deepEqual(otherSummary.snapshots, { included: 0, baselines: 0 });
  assert.equal(otherSummary.latest, null);
  assert.equal(otherSummary.counts.added, 0);
});

test('backlog linkage follows explicit observation links and owner decisions without creating work', () => {
  const db = setup(); const svc = new ProductIntelligenceService(db); const s = svc.addSource(source());
  const t = (hour) => `2026-12-21T${String(hour).padStart(2, '0')}:00:00.000Z`;
  svc.recordSnapshot({ projectId: 'p1', sourceId: s.id, observedAt: t(10), observations: [
    obsFor('pro', { statement: 'Pro $10', priceAmount: 10 }),
    obsFor('team', { statement: 'Team $30', priceAmount: 30 }),
  ] });
  const second = svc.recordSnapshot({ projectId: 'p1', sourceId: s.id, observedAt: t(12), observations: [
    obsFor('pro', { statement: 'Pro $12', priceAmount: 12 }),
    obsFor('team', { statement: 'Team $30', priceAmount: 30 }),
    obsFor('enterprise', { statement: 'Enterprise $99', priceAmount: 99 }),
  ] });
  const first = svc.listSnapshots({ projectId: 'p1', sourceId: s.id, includeItems: true }).snapshots[0];
  const proFirst = first.items.find((i) => i.trackKey === 'pro');
  const proSecond = second.items.find((i) => i.trackKey === 'pro');
  const enterprise = second.items.find((i) => i.trackKey === 'enterprise');
  const o1 = svc.createOpportunity({ projectId: 'p1', observationId: proFirst.id, title: 'Pro pricing review first', rationale: 'Synthetic first observation' });
  const o2 = svc.createOpportunity({ projectId: 'p1', observationId: proSecond.id, title: 'Pro pricing review second', rationale: 'Synthetic second observation' });
  const o3 = svc.createOpportunity({ projectId: 'p1', observationId: enterprise.id, title: 'Enterprise review', rationale: 'Synthetic enterprise observation' });
  const o4 = svc.createOpportunity({ projectId: 'p1', title: 'Unlinked idea', rationale: 'No observation reference' });
  const manual = svc.addObservation({ projectId: 'p1', sourceId: s.id, competitor: 'Acme', category: 'complaint', statement: 'Manual complaint', evidenceExcerpt: 'Manual excerpt' });
  const o5 = svc.createOpportunity({ projectId: 'p1', observationId: manual.id, title: 'Manual observation review', rationale: 'Synthetic manual observation' });
  svc.decideOpportunity(o2.id, { status: 'accepted', ownerDecision: 'Run a small synthetic validation only', decidedBy: 'owner' });
  svc.decideOpportunity(o3.id, { status: 'rejected', ownerDecision: 'Not now', decidedBy: 'owner' });

  const workBefore = db.prepare('SELECT COUNT(*) c FROM work_items').get().c;
  const obsBefore = svc.listObservations({ projectId: 'p1' }).length;
  const linkage = svc.backlogLinkage({ projectId: 'p1' });
  assert.equal(db.prepare('SELECT COUNT(*) c FROM work_items').get().c, workBefore);
  assert.equal(svc.listObservations({ projectId: 'p1' }).length, obsBefore);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM product_opportunities').get().c, 5);
  assert.deepEqual(linkage.tracks.map((x) => x.trackKey), ['enterprise', 'pro', 'team']);
  const pro = linkage.tracks.find((x) => x.trackKey === 'pro');
  assert.equal(pro.observations.length, 2);
  assert.equal(pro.latestObservationId, proSecond.id);
  assert.deepEqual(pro.linkedOpportunityIds, [o1.id, o2.id]);
  assert.deepEqual(pro.decisionCounts, { proposed: 1, reviewing: 0, accepted: 1, rejected: 0, archived: 0 });
  assert.equal(pro.latestDecision.opportunityId, o2.id);
  assert.equal(pro.latestDecision.status, 'accepted');
  assert.equal(pro.latestDecision.ownerDecision, 'Run a small synthetic validation only');
  const team = linkage.tracks.find((x) => x.trackKey === 'team');
  assert.deepEqual(team.opportunities, []); assert.equal(team.latestDecision, null);
  const ent = linkage.tracks.find((x) => x.trackKey === 'enterprise');
  assert.deepEqual(ent.decisionCounts, { proposed: 0, reviewing: 0, accepted: 0, rejected: 1, archived: 0 });
  assert.equal(ent.latestDecision.opportunityId, o3.id);
  assert.equal(linkage.direct.length, 1); assert.equal(linkage.direct[0].observationId, manual.id);
  assert.deepEqual(linkage.direct[0].opportunities.map((o) => o.id), [o5.id]);
  assert.deepEqual(linkage.unlinkedOpportunities.map((o) => o.id), [o4.id]);
  assert.equal(linkage.totals.tracks, 3);
  assert.equal(linkage.totals.trackedObservations, 5);
  assert.equal(linkage.totals.directObservations, 1);
  assert.equal(linkage.totals.linkedOpportunities, 4);
  assert.equal(linkage.totals.unlinkedOpportunities, 1);
  assert.match(linkage.note, /never creates opportunities, work items or mandatory work/);

  const onlyPro = svc.backlogLinkage({ projectId: 'p1', trackKey: 'pro' });
  assert.deepEqual(onlyPro.tracks.map((x) => x.trackKey), ['pro']);
  assert.equal(onlyPro.direct.length, 0);
  assert.equal(onlyPro.totals.linkedOpportunities, 2);
  const onlySource = svc.backlogLinkage({ projectId: 'p1', sourceId: s.id });
  assert.equal(onlySource.totals.linkedOpportunities, 4);
  assert.equal(svc.backlogLinkage({ projectId: 'p2' }).tracks.length, 0);
  assert.equal(svc.backlogLinkage({ projectId: 'p2' }).unlinkedOpportunities.length, 0);
  assert.throws(() => svc.backlogLinkage({ projectId: 'p1', sourceId: 'pis_missing' }), /source not found in the explicit project/);
});

test('pure snapshot diff validates inputs, normalizes currency and reports identical snapshots', () => {
  const svc = new ProductIntelligenceService(setup());
  const before = [
    { trackKey: 'pro', statement: 'Pro $10', category: 'pricing', priceAmount: 10, priceCurrency: 'usd', pricePeriod: 'month' },
    { id: 'obs_legacy', statement: 'Legacy' },
  ];
  const after = [
    { trackKey: 'pro', statement: 'Pro $10', category: 'pricing', priceAmount: 10, priceCurrency: 'USD', pricePeriod: 'month' },
    { trackKey: 'new', statement: 'New' },
  ];
  const d = svc.diffSnapshots(before, after);
  assert.deepEqual(d.counts, { added: 1, removed: 1, changed: 0, unchanged: 1 });
  assert.equal(d.identical, false); assert.equal(d.added[0].trackKey, 'new');
  assert.equal(d.removed[0].observationId, 'obs_legacy');
  assert.equal(d.changedFields.priceCurrency, 0);
  const same = svc.diffSnapshots(after, after);
  assert.equal(same.identical, true); assert.deepEqual(same.counts, { added: 0, removed: 0, changed: 0, unchanged: 2 });
  const currencyOnly = svc.diffSnapshots(
    [{ trackKey: 'x', priceAmount: 10, priceCurrency: 'USD', pricePeriod: 'month' }],
    [{ trackKey: 'x', priceAmount: 10, priceCurrency: 'EUR', pricePeriod: 'month' }],
  );
  assert.deepEqual(currencyOnly.changed[0].fields, ['priceCurrency']);
  assert.equal(currencyOnly.priceChanges[0].currencyChanged, true);
  assert.equal(currencyOnly.priceChanges[0].amountDelta, null);
  assert.equal(currencyOnly.priceChanges[0].percentChange, null);
  assert.throws(() => svc.diffSnapshots(null, []), /two arrays/);
  assert.throws(() => svc.diffSnapshots([{ statement: 'no key' }], []), /requires trackKey or id/);
  assert.throws(() => svc.diffSnapshots([{ trackKey: 'a' }, { trackKey: 'a' }], []), /duplicate snapshot item key/);
  const capabilities = svc.capabilities();
  assert.equal(capabilities.manualOnly, true); assert.equal(capabilities.networkCalls, false);
  assert.equal(capabilities.scheduler, false); assert.equal(capabilities.automaticWork, false);
  assert.deepEqual(capabilities.collectionMethods, ['manual_check', 'owner_upload', 'owner_note', 'other']);
  assert.match(capabilities.note, /No website fetch, price refresh, currency conversion/);
});

test('snapshot workflows make no network calls', () => {
  const svc = new ProductIntelligenceService(setup()); const s = svc.addSource(source());
  const originalFetch = globalThis.fetch; let fetchCalls = 0;
  globalThis.fetch = () => { fetchCalls += 1; throw new Error('network forbidden in product intelligence tests'); };
  try {
    const r = svc.recordSnapshot({ projectId: 'p1', sourceId: s.id, observedAt: '2026-12-21T10:00:00.000Z', observations: [obsFor('pro')] });
    svc.recordSnapshot({ projectId: 'p1', sourceId: s.id, observedAt: '2026-12-21T10:05:00.000Z', observations: [obsFor('pro', { priceAmount: 11 })] });
    svc.snapshotDiff({ projectId: 'p1', sourceId: s.id });
    svc.listSnapshots({ projectId: 'p1', includeItems: true });
    svc.priceHistory({ projectId: 'p1' }); svc.changeSummary({ projectId: 'p1' }); svc.backlogLinkage({ projectId: 'p1' });
    assert.equal(fetchCalls, 0);
    assert.equal(r.counts.added, 1);
    assert.equal(svc.listSnapshots({ projectId: 'p1' }).total, 2);
  } finally { globalThis.fetch = originalFetch; }
});
