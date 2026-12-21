// V5 Product Intelligence — source-tracked observations and reviewable
// opportunity backlog. No invented capabilities and no automatic work.
//
// Manual-only snapshot increment: an owner can record one source's complete
// set of tracked observations at a given observedAt time (a snapshot), then
// derive deterministic diffs, price history, change summaries and read-only
// backlog/decision linkage. Snapshot metadata is stored in the existing
// evidence_excerpt column as a versioned JSON envelope (no migration). Nothing
// here fetches a website, refreshes a price, converts currency, schedules a
// collection or turns an observation into mandatory work.
import { randomUUID, createHash } from 'node:crypto';

const now = () => new Date().toISOString();
export const PI_SOURCE_TYPES = ['competitor','review','app_store','pricing_page','publication','regulatory','owner_feedback','other'];
export const PI_OBSERVATION_CATEGORIES = ['feature','pricing','complaint','market_trend','technology','regulatory','customer_feedback'];
export const PI_COLLECTION_METHODS = ['manual_check','owner_upload','owner_note','other'];
export const PI_SNAPSHOT_ENVELOPE = 'shall_product_intel_snapshot_v1';
export const PI_MAX_SNAPSHOT_ITEMS = 500;
const PI_SNAPSHOT_FIELDS = ['competitor','category','statement','evidenceExcerpt','priceAmount','priceCurrency','pricePeriod','market','confidence'];
const PI_SNAPSHOT_NOTE = 'Derived only from manually recorded observations. No website fetch, price refresh, currency conversion, scheduled collection or automatic work creation is performed.';

const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};
const date = (value, name, required = false) => {
  if (value == null && !required) return null;
  const ms = Date.parse(value); if (!Number.isFinite(ms)) throw new Error(`${name} must be an ISO timestamp`); return new Date(ms).toISOString();
};
const num = (value, name, min, max) => { const n = Number(value); if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${name} must be between ${min} and ${max}`); return n; };
const round6 = (value) => Math.round((value + Number.EPSILON) * 1e6) / 1e6;
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const snapshotIdFor = (projectId, sourceId, observedAt) => `pisnap_${sha256(['shall-product-intel-snapshot-v1', projectId, sourceId, observedAt].join('\u0000')).slice(0, 24)}`;
const observationIdFor = (snapshotId, trackKey) => `pio_${sha256(['shall-product-intel-observation-v1', snapshotId, trackKey].join('\u0000')).slice(0, 24)}`;
const normalizeCurrency = (value) => { const v = text(value, 'priceCurrency', 12); return v == null ? null : v.toUpperCase(); };
const sameValue = (a, b) => (a == null && b == null) || a === b;
const priceTupleOf = (item) => ({ amount: item.priceAmount ?? null, currency: item.priceCurrency ?? null, period: item.pricePeriod ?? null });
const inWindow = (observedAt, from, to) => (!from || observedAt >= from) && (!to || observedAt <= to);

const decodeSnapshotEvidence = (value) => {
  if (typeof value !== 'string' || !value.trimStart().startsWith('{')) return null;
  try {
    const parsed = JSON.parse(value);
    if (!parsed || parsed.__shallProductIntelSnapshot !== PI_SNAPSHOT_ENVELOPE) return null;
    if (typeof parsed.snapshotId !== 'string' || typeof parsed.trackKey !== 'string' || typeof parsed.observedAt !== 'string') return null;
    return {
      note: parsed.note ?? null, snapshotId: parsed.snapshotId, trackKey: parsed.trackKey, observedAt: parsed.observedAt,
      collectionMethod: parsed.collectionMethod ?? null, collectedBy: parsed.collectedBy ?? null,
    };
  } catch { return null; }
};

const snapshotItemKey = (raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('snapshot items must be objects');
  const key = raw.trackKey ?? raw.id ?? raw.observationId ?? null;
  if (typeof key !== 'string' || !key.trim()) throw new Error('snapshot item requires trackKey or id');
  return key;
};

const snapshotItemView = (raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('snapshot item must be an object');
  const currency = raw.priceCurrency == null ? null : String(raw.priceCurrency).trim().toUpperCase();
  return {
    trackKey: raw.trackKey ?? null, observationId: raw.observationId ?? raw.id ?? null, snapshotId: raw.snapshotId ?? null, observedAt: raw.observedAt ?? null,
    competitor: raw.competitor ?? null, category: raw.category ?? null, statement: raw.statement ?? null, evidenceExcerpt: raw.evidenceExcerpt ?? null,
    priceAmount: raw.priceAmount ?? null, priceCurrency: currency || null, pricePeriod: raw.pricePeriod ?? null, market: raw.market ?? null, confidence: raw.confidence ?? null,
  };
};

const priceChangeDetail = (before, after) => {
  const from = priceTupleOf(before); const to = priceTupleOf(after);
  const sameCurrency = (from.currency ?? '') === (to.currency ?? '');
  const samePeriod = (from.period ?? '') === (to.period ?? '');
  if (sameValue(from.amount, to.amount) && sameCurrency && samePeriod) return null;
  const bothNumeric = from.amount != null && to.amount != null;
  const amountDelta = bothNumeric && sameCurrency ? round6(to.amount - from.amount) : null;
  const percentChange = amountDelta != null && from.amount > 0 ? round6((amountDelta / from.amount) * 100) : null;
  return {
    from, to, amountDelta, percentChange, currencyChanged: !sameCurrency, periodChanged: !samePeriod,
    appeared: from.amount == null && to.amount != null, disappeared: from.amount != null && to.amount == null,
  };
};

function diffSnapshotItems(beforeItems, afterItems) {
  if (!Array.isArray(beforeItems) || !Array.isArray(afterItems)) throw new Error('snapshot diff requires two arrays of observations');
  const before = new Map(); const after = new Map();
  for (const raw of beforeItems) { const key = snapshotItemKey(raw); if (before.has(key)) throw new Error(`duplicate snapshot item key: ${key}`); before.set(key, snapshotItemView(raw)); }
  for (const raw of afterItems) { const key = snapshotItemKey(raw); if (after.has(key)) throw new Error(`duplicate snapshot item key: ${key}`); after.set(key, snapshotItemView(raw)); }
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort(compareText);
  const added = []; const removed = []; const changed = []; const unchanged = []; const priceChanges = [];
  const changedFields = Object.fromEntries(PI_SNAPSHOT_FIELDS.map((field) => [field, 0]));
  for (const key of keys) {
    const a = before.get(key); const b = after.get(key);
    if (!a) { added.push(b); continue; }
    if (!b) { removed.push(a); continue; }
    const fields = PI_SNAPSHOT_FIELDS.filter((field) => !sameValue(a[field], b[field]));
    if (!fields.length) { unchanged.push(b); continue; }
    const changes = {}; for (const field of fields) { changes[field] = { from: a[field], to: b[field] }; changedFields[field] += 1; }
    const priceChange = priceChangeDetail(a, b);
    changed.push({ trackKey: key, fields, changes, before: a, after: b, priceChange });
    if (priceChange) priceChanges.push({ trackKey: key, observationIdBefore: a.observationId, observationIdAfter: b.observationId, before: a, after: b, ...priceChange });
  }
  return {
    added, removed, changed, unchanged,
    counts: { added: added.length, removed: removed.length, changed: changed.length, unchanged: unchanged.length },
    changedFields, priceChanges, identical: added.length === 0 && removed.length === 0 && changed.length === 0,
    beforeCount: before.size, afterCount: after.size,
  };
}

export class ProductIntelligenceService {
  constructor(db) { this.db = db; }
  #project(projectId) { if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found'); }
  #explicitSource(projectId, sourceId) {
    if (!sourceId) throw new Error('sourceId is required');
    const source = this.#sourceRow(sourceId);
    if (!source || source.project_id !== projectId) throw new Error('source not found in the explicit project');
    return source;
  }
  #optionalSource(projectId, sourceId) {
    if (sourceId == null) return null;
    const source = this.#sourceRow(sourceId);
    if (!source || source.project_id !== projectId) throw new Error('source not found in the explicit project');
    return source;
  }
  #sourceRow(id) { return this.db.prepare('SELECT * FROM product_sources WHERE id = ?').get(id) ?? null; }
  #sourceView(r) {
    return {
      id: r.id, projectId: r.project_id, url: r.url, title: r.title ?? null, publisher: r.publisher ?? null, sourceType: r.source_type,
      retrievedAt: r.retrieved_at, publishedAt: r.published_at ?? null, market: r.market ?? null, currency: r.currency ?? null,
      reliability: r.reliability, accessNotes: r.access_notes ?? null, createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at,
    };
  }
  addSource({ projectId, url, title = null, publisher = null, sourceType = 'other', retrievedAt = null, publishedAt = null, market = null, currency = null, reliability = 'unknown', accessNotes = null, createdBy = 'owner' } = {}) {
    this.#project(projectId);
    let parsed; try { parsed = new URL(url); } catch { throw new Error('source url must be an absolute http(s) URL'); }
    if (!['http:','https:'].includes(parsed.protocol)) throw new Error('source url must be an absolute http(s) URL');
    if (!PI_SOURCE_TYPES.includes(sourceType)) throw new Error('invalid source type');
    if (!['high','medium','low','unknown'].includes(reliability)) throw new Error('invalid source reliability');
    const retrieved = date(retrievedAt ?? now(), 'retrievedAt', true); const published = date(publishedAt, 'publishedAt');
    const id = `pis_${randomUUID().slice(0, 12)}`; const at = now();
    try {
      this.db.prepare('INSERT INTO product_sources (id,project_id,url,title,publisher,source_type,retrieved_at,published_at,market,currency,reliability,access_notes,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, projectId, parsed.toString(), text(title, 'title', 400), text(publisher, 'publisher', 240), sourceType, retrieved, published, text(market, 'market', 160), text(currency, 'currency', 12), reliability, text(accessNotes, 'accessNotes', 2000), createdBy || 'owner', at, at);
    } catch (error) { if (/UNIQUE/i.test(error.message)) throw new Error('source URL already recorded in this project'); throw error; }
    return this.getSource(id);
  }
  getSource(id) { return this.#sourceView(this.#sourceRow(id)); }
  listSources({ projectId } = {}) {
    if (!projectId) throw new Error('projectId is required');
    return this.db.prepare('SELECT * FROM product_sources WHERE project_id = ? ORDER BY retrieved_at DESC, rowid DESC LIMIT 500').all(projectId).map((r) => this.#sourceView(r));
  }
  #obsRow(id) { return this.db.prepare('SELECT * FROM product_observations WHERE id = ?').get(id) ?? null; }
  #obsView(r) {
    const env = decodeSnapshotEvidence(r.evidence_excerpt);
    return {
      id: r.id, projectId: r.project_id, sourceId: r.source_id, competitor: r.competitor ?? null, category: r.category,
      statement: r.statement, evidenceExcerpt: env ? (env.note ?? null) : (r.evidence_excerpt ?? null), priceAmount: r.price_amount ?? null, priceCurrency: r.price_currency ?? null,
      pricePeriod: r.price_period ?? null, market: r.market ?? null, confidence: r.confidence, verificationStatus: r.verification_status,
      reviewedBy: r.reviewed_by ?? null, reviewedAt: r.reviewed_at ?? null, createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at,
      trackKey: env?.trackKey ?? null, snapshotId: env?.snapshotId ?? null, observedAt: env?.observedAt ?? null, collectionMethod: env?.collectionMethod ?? null,
      provenance: env ? {
        mode: 'snapshot', snapshotId: env.snapshotId, trackKey: env.trackKey, observedAt: env.observedAt,
        collectionMethod: env.collectionMethod, collectedBy: env.collectedBy,
      } : {
        mode: 'manual', snapshotId: null, trackKey: null, observedAt: null, collectionMethod: null, collectedBy: null,
      },
    };
  }
  addObservation({ projectId = null, sourceId, competitor = null, category, statement, evidenceExcerpt = null, priceAmount = null, priceCurrency = null, pricePeriod = null, market = null, confidence = 0.5 } = {}) {
    const source = this.#sourceRow(sourceId); if (!source) throw new Error('source not found');
    if (projectId && projectId !== source.project_id) throw new Error('source not found in the explicit project');
    if (!PI_OBSERVATION_CATEGORIES.includes(category)) throw new Error('invalid observation category');
    const conf = num(confidence, 'confidence', 0, 1);
    let price = null;
    if (priceAmount != null) { price = Number(priceAmount); if (!Number.isFinite(price) || price < 0) throw new Error('priceAmount must be a non-negative number'); }
    const curr = text(priceCurrency, 'priceCurrency', 12);
    if (price != null && !curr) throw new Error('priceCurrency is required when priceAmount is recorded');
    const id = `pio_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare('INSERT INTO product_observations (id,project_id,source_id,competitor,category,statement,evidence_excerpt,price_amount,price_currency,price_period,market,confidence,verification_status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, source.project_id, sourceId, text(competitor, 'competitor', 160), category, text(statement, 'statement', 6000, true), text(evidenceExcerpt, 'evidenceExcerpt', 6000), price, curr, text(pricePeriod, 'pricePeriod', 80), text(market ?? source.market, 'market', 160), conf, 'unverified', 'owner', at, at);
    return this.#obsView(this.#obsRow(id));
  }
  listObservations({ projectId = null, sourceId = null, category = null, verificationStatus = null } = {}) {
    let sql = 'SELECT * FROM product_observations WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (sourceId) { sql += ' AND source_id = ?'; args.push(sourceId); }
    if (category) { sql += ' AND category = ?'; args.push(category); }
    if (verificationStatus) { sql += ' AND verification_status = ?'; args.push(verificationStatus); }
    sql += ' ORDER BY created_at DESC LIMIT 500';
    return this.db.prepare(sql).all(...args).map((r) => this.#obsView(r));
  }
  reviewObservation(id, { verificationStatus, reviewedBy = 'owner' } = {}) {
    const row = this.#obsRow(id); if (!row) throw new Error('observation not found');
    if (!['unverified','reviewed','outdated'].includes(verificationStatus)) throw new Error('invalid verification status');
    const by = text(reviewedBy, 'reviewedBy', 160, true); const at = now();
    this.db.prepare('UPDATE product_observations SET verification_status=?, reviewed_by=?, reviewed_at=?, updated_at=? WHERE id=?').run(verificationStatus, by, at, at, id);
    return this.#obsView(this.#obsRow(id));
  }

  // ---- manual observation snapshots ----------------------------------------
  #snapshots(projectId) {
    const rows = this.db.prepare('SELECT * FROM product_observations WHERE project_id = ? ORDER BY created_at ASC, rowid ASC').all(projectId);
    const map = new Map();
    for (const row of rows) {
      const env = decodeSnapshotEvidence(row.evidence_excerpt); if (!env) continue;
      const view = this.#obsView(row);
      let snap = map.get(env.snapshotId);
      if (!snap) {
        snap = {
          snapshotId: env.snapshotId, projectId: view.projectId, sourceId: view.sourceId, observedAt: env.observedAt, recordedAt: view.createdAt,
          collectionMethod: env.collectionMethod, collectedBy: env.collectedBy, items: [],
        };
        map.set(env.snapshotId, snap);
      }
      snap.items.push(view);
    }
    const snapshots = [...map.values()];
    for (const snap of snapshots) {
      snap.items.sort((a, b) => compareText(a.trackKey, b.trackKey));
      snap.digest = sha256(JSON.stringify({ sourceId: snap.sourceId, observedAt: snap.observedAt, items: snap.items.map(snapshotItemView) }));
    }
    snapshots.sort((a, b) => compareText(a.observedAt, b.observedAt) || compareText(a.sourceId, b.sourceId) || compareText(a.snapshotId, b.snapshotId));
    return snapshots;
  }
  #snapshotSummary(snap) {
    return {
      snapshotId: snap.snapshotId, projectId: snap.projectId, sourceId: snap.sourceId, observedAt: snap.observedAt, recordedAt: snap.recordedAt,
      collectionMethod: snap.collectionMethod, collectedBy: snap.collectedBy, itemCount: snap.items.length, digest: snap.digest,
      observationIds: snap.items.map((item) => item.id), trackKeys: snap.items.map((item) => item.trackKey),
    };
  }
  #previousSnapshot(snapshots, snap) {
    let prev = null;
    for (const candidate of snapshots) {
      if (candidate.sourceId !== snap.sourceId || candidate.snapshotId === snap.snapshotId) continue;
      if (candidate.observedAt < snap.observedAt && (!prev || candidate.observedAt > prev.observedAt)) prev = candidate;
    }
    return prev;
  }
  #snapshotReceipt(snapshots, snap, { replay, inserted }) {
    const prev = this.#previousSnapshot(snapshots, snap);
    const body = diffSnapshotItems(prev ? prev.items : [], snap.items);
    return {
      ...this.#snapshotSummary(snap), replay, inserted, existing: snap.items.length - inserted,
      previous: prev ? this.#snapshotSummary(prev) : null,
      counts: body.counts, changedFields: body.changedFields, added: body.added, removed: body.removed, changed: body.changed,
      unchanged: body.unchanged, priceChanges: body.priceChanges, identical: body.identical,
      beforeCount: body.beforeCount, afterCount: body.afterCount, items: snap.items, note: PI_SNAPSHOT_NOTE,
    };
  }
  recordSnapshot({ projectId = null, sourceId = null, observedAt = null, method = 'manual_check', collectedBy = 'owner', observations = [] } = {}) {
    this.#project(projectId);
    const source = this.#explicitSource(projectId, sourceId);
    if (!PI_COLLECTION_METHODS.includes(method)) throw new Error('invalid collection method');
    const by = text(collectedBy ?? 'owner', 'collectedBy', 160, true);
    const at = now();
    const observed = date(observedAt ?? at, 'observedAt', true);
    if (!Array.isArray(observations) || observations.length === 0) throw new Error('observations must be a non-empty array');
    if (observations.length > PI_MAX_SNAPSHOT_ITEMS) throw new Error(`a snapshot may contain at most ${PI_MAX_SNAPSHOT_ITEMS} observations`);
    const snapshotId = snapshotIdFor(projectId, source.id, observed);
    const prepared = []; const keys = new Set();
    for (let index = 0; index < observations.length; index += 1) {
      const item = observations[index];
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`observations[${index}] must be an object`);
      const trackKey = text(item.trackKey, 'trackKey', 160, true);
      if (keys.has(trackKey)) throw new Error(`duplicate trackKey in snapshot: ${trackKey}`);
      keys.add(trackKey);
      if (!PI_OBSERVATION_CATEGORIES.includes(item.category)) throw new Error('invalid observation category');
      const confidence = num(item.confidence ?? 0.5, 'confidence', 0, 1);
      let priceAmount = null;
      if (item.priceAmount != null) { priceAmount = Number(item.priceAmount); if (!Number.isFinite(priceAmount) || priceAmount < 0) throw new Error('priceAmount must be a non-negative number'); }
      const priceCurrency = normalizeCurrency(item.priceCurrency);
      if (priceAmount != null && !priceCurrency) throw new Error('priceCurrency is required when priceAmount is recorded');
      prepared.push({
        id: observationIdFor(snapshotId, trackKey), trackKey,
        competitor: text(item.competitor ?? null, 'competitor', 160),
        category: item.category,
        statement: text(item.statement, 'statement', 6000, true),
        evidenceExcerpt: text(item.evidenceExcerpt ?? null, 'evidenceExcerpt', 6000),
        priceAmount, priceCurrency,
        pricePeriod: text(item.pricePeriod ?? null, 'pricePeriod', 80),
        market: text(item.market ?? source.market ?? null, 'market', 160),
        confidence,
      });
    }
    prepared.sort((a, b) => compareText(a.trackKey, b.trackKey));
    const before = this.#snapshots(projectId);
    const existing = before.find((snap) => snap.snapshotId === snapshotId) ?? null;
    if (existing) {
      const stored = existing.items;
      const same = existing.sourceId === source.id && existing.observedAt === observed && existing.collectionMethod === method && existing.collectedBy === by
        && stored.length === prepared.length
        && stored.every((view, index) => {
          const left = snapshotItemView(view); const right = snapshotItemView(prepared[index]);
          return view.id === prepared[index].id && left.trackKey === right.trackKey && PI_SNAPSHOT_FIELDS.every((field) => sameValue(left[field], right[field]));
        });
      if (!same) throw new Error('snapshot already recorded with different values');
      return this.#snapshotReceipt(before, existing, { replay: true, inserted: 0 });
    }
    if (prepared.length) {
      this.db.exec('SAVEPOINT shall_product_intel_snapshot');
      try {
        const insert = this.db.prepare('INSERT INTO product_observations (id,project_id,source_id,competitor,category,statement,evidence_excerpt,price_amount,price_currency,price_period,market,confidence,verification_status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
        for (const item of prepared) {
          const envelope = JSON.stringify({
            __shallProductIntelSnapshot: PI_SNAPSHOT_ENVELOPE, note: item.evidenceExcerpt, snapshotId, trackKey: item.trackKey,
            observedAt: observed, collectionMethod: method, collectedBy: by,
          });
          insert.run(item.id, projectId, source.id, item.competitor, item.category, item.statement, envelope, item.priceAmount, item.priceCurrency, item.pricePeriod, item.market, item.confidence, 'unverified', 'owner', at, at);
        }
        this.db.exec('RELEASE shall_product_intel_snapshot');
      } catch (error) { this.db.exec('ROLLBACK TO shall_product_intel_snapshot'); this.db.exec('RELEASE shall_product_intel_snapshot'); throw error; }
    }
    const after = this.#snapshots(projectId);
    const created = after.find((snap) => snap.snapshotId === snapshotId);
    return this.#snapshotReceipt(after, created, { replay: false, inserted: prepared.length });
  }
  listSnapshots({ projectId = null, sourceId = null, includeItems = false } = {}) {
    this.#project(projectId);
    const source = this.#optionalSource(projectId, sourceId);
    const snapshots = this.#snapshots(projectId).filter((snap) => !source || snap.sourceId === source.id);
    return {
      projectId, generatedAt: now(),
      snapshots: snapshots.map((snap) => ({ ...this.#snapshotSummary(snap), ...(includeItems ? { items: snap.items } : {}) })),
      total: snapshots.length,
      note: 'Snapshots are manual observation collections ordered by observedAt (oldest first); they are derived from recorded observations, not fetched or scheduled.',
    };
  }
  snapshotDiff({ projectId = null, sourceId = null, fromSnapshotId = null, toSnapshotId = null } = {}) {
    this.#project(projectId);
    const source = this.#explicitSource(projectId, sourceId);
    const all = this.#snapshots(projectId);
    const mine = all.filter((snap) => snap.sourceId === source.id);
    if (!mine.length) throw new Error('no recorded snapshots for this source');
    const find = (id, label) => {
      const found = mine.find((snap) => snap.snapshotId === id);
      if (found) return found;
      throw new Error(all.some((snap) => snap.snapshotId === id) ? `${label} snapshot does not belong to the explicit source` : `${label} snapshot not found in the explicit project`);
    };
    const to = toSnapshotId ? find(toSnapshotId, 'to') : mine[mine.length - 1];
    const from = fromSnapshotId ? find(fromSnapshotId, 'from') : this.#previousSnapshot(all, to);
    if (from && from.observedAt > to.observedAt) throw new Error('from snapshot must not be newer than to snapshot');
    const body = diffSnapshotItems(from ? from.items : [], to.items);
    return {
      projectId, sourceId: source.id, from: from ? this.#snapshotSummary(from) : null, to: this.#snapshotSummary(to),
      ...body, note: PI_SNAPSHOT_NOTE,
    };
  }
  diffSnapshots(before = [], after = []) {
    return { ...diffSnapshotItems(before, after), note: PI_SNAPSHOT_NOTE };
  }
  priceHistory({ projectId = null, sourceId = null, trackKey = null, competitor = null, from = null, to = null } = {}) {
    this.#project(projectId);
    const source = this.#optionalSource(projectId, sourceId);
    const keyFilter = trackKey == null ? null : text(trackKey, 'trackKey', 160, true);
    const compFilter = competitor == null ? null : text(competitor, 'competitor', 160, true);
    const fromIso = from == null ? null : date(from, 'from');
    const toIso = to == null ? null : date(to, 'to');
    if (fromIso && toIso && fromIso > toIso) throw new Error('from must not be after to');
    const snapshots = this.#snapshots(projectId);
    const diffs = new Map();
    for (const snap of snapshots) diffs.set(snap.snapshotId, diffSnapshotItems(this.#previousSnapshot(snapshots, snap)?.items ?? [], snap.items));
    const everPriced = new Set();
    for (const snap of snapshots) for (const item of snap.items) if (item.priceAmount != null) everPriced.add(`${snap.sourceId}\u0000${item.trackKey}`);
    const tracks = new Map();
    for (const snap of snapshots) {
      if (source && snap.sourceId !== source.id) continue;
      if (!inWindow(snap.observedAt, fromIso, toIso)) continue;
      const changes = new Map((diffs.get(snap.snapshotId)?.changed ?? []).map((entry) => [entry.trackKey, entry]));
      for (const item of snap.items) {
        if (keyFilter && item.trackKey !== keyFilter) continue;
        if (compFilter && item.competitor !== compFilter) continue;
        const key = `${snap.sourceId}\u0000${item.trackKey}`;
        let track = tracks.get(key);
        if (!track) { track = { sourceId: snap.sourceId, trackKey: item.trackKey, points: [], priceChanges: [] }; tracks.set(key, track); }
        const entry = changes.get(item.trackKey) ?? null;
        track.points.push({
          observationId: item.id, snapshotId: snap.snapshotId, sourceId: snap.sourceId, observedAt: snap.observedAt, recordedAt: snap.recordedAt,
          category: item.category, statement: item.statement, evidenceExcerpt: item.evidenceExcerpt, competitor: item.competitor, market: item.market,
          confidence: item.confidence, priceAmount: item.priceAmount, priceCurrency: item.priceCurrency, pricePeriod: item.pricePeriod,
          verificationStatus: item.verificationStatus, changedFields: entry ? entry.fields : [], priceChange: entry ? entry.priceChange : null,
        });
        if (entry?.priceChange) track.priceChanges.push({ observedAt: snap.observedAt, snapshotId: snap.snapshotId, observationId: item.id, ...entry.priceChange });
      }
    }
    const list = [...tracks.values()]
      .filter((track) => everPriced.has(`${track.sourceId}\u0000${track.trackKey}`) || track.points.some((point) => point.priceChange != null))
      .sort((a, b) => compareText(a.sourceId, b.sourceId) || compareText(a.trackKey, b.trackKey));
    for (const track of list) {
      track.points.sort((a, b) => compareText(a.observedAt, b.observedAt) || compareText(a.observationId, b.observationId));
      track.observationCount = track.points.length;
      track.firstObservedAt = track.points[0].observedAt;
      const lastPoint = track.points[track.points.length - 1];
      track.lastObservedAt = lastPoint.observedAt;
      track.latestObservationId = lastPoint.observationId;
      track.latest = {
        observationId: lastPoint.observationId, observedAt: lastPoint.observedAt, competitor: lastPoint.competitor, category: lastPoint.category,
        statement: lastPoint.statement, priceAmount: lastPoint.priceAmount, priceCurrency: lastPoint.priceCurrency,
        pricePeriod: lastPoint.pricePeriod, verificationStatus: lastPoint.verificationStatus,
      };
      track.currentPrice = lastPoint.priceAmount == null ? null : priceTupleOf(lastPoint);
    }
    const totals = { tracks: list.length, points: 0, priceChanges: 0, priceIncreases: 0, priceDecreases: 0, currencyChanges: 0, periodChanges: 0, appeared: 0, disappeared: 0 };
    for (const track of list) {
      totals.points += track.points.length; totals.priceChanges += track.priceChanges.length;
      for (const change of track.priceChanges) {
        if (change.amountDelta != null && change.amountDelta > 0) totals.priceIncreases += 1;
        if (change.amountDelta != null && change.amountDelta < 0) totals.priceDecreases += 1;
        if (change.currencyChanged) totals.currencyChanges += 1;
        if (change.periodChanged) totals.periodChanges += 1;
        if (change.appeared) totals.appeared += 1;
        if (change.disappeared) totals.disappeared += 1;
      }
    }
    return {
      projectId, generatedAt: now(),
      filters: { projectId, sourceId: source ? source.id : null, trackKey: keyFilter, competitor: compFilter, from: fromIso, to: toIso },
      tracks: list, totals,
      note: `${PI_SNAPSHOT_NOTE} Price changes compare consecutive recorded snapshots for the same track; amount deltas are only calculated when the currency is unchanged.`,
    };
  }
  changeSummary({ projectId = null, sourceId = null, trackKey = null, competitor = null, from = null, to = null } = {}) {
    this.#project(projectId);
    const source = this.#optionalSource(projectId, sourceId);
    const keyFilter = trackKey == null ? null : text(trackKey, 'trackKey', 160, true);
    const compFilter = competitor == null ? null : text(competitor, 'competitor', 160, true);
    const fromIso = from == null ? null : date(from, 'from');
    const toIso = to == null ? null : date(to, 'to');
    if (fromIso && toIso && fromIso > toIso) throw new Error('from must not be after to');
    const snapshots = this.#snapshots(projectId);
    const included = snapshots.filter((snap) => (!source || snap.sourceId === source.id) && inWindow(snap.observedAt, fromIso, toIso));
    const counts = { added: 0, removed: 0, changed: 0, unchanged: 0 };
    const byField = Object.fromEntries(PI_SNAPSHOT_FIELDS.map((field) => [field, 0]));
    const price = { changes: 0, increases: 0, decreases: 0, currencyChanges: 0, periodChanges: 0, appeared: 0, disappeared: 0 };
    const events = [];
    const matches = (item) => (!keyFilter || item.trackKey === keyFilter) && (!compFilter || item.competitor === compFilter);
    for (const snap of included) {
      const prev = this.#previousSnapshot(snapshots, snap);
      const body = diffSnapshotItems(prev ? prev.items : [], snap.items);
      const added = body.added.filter(matches);
      const removed = body.removed.filter(matches);
      const changed = body.changed.filter((entry) => matches(entry.after) || matches(entry.before));
      const unchanged = body.unchanged.filter(matches);
      const eventCounts = { added: added.length, removed: removed.length, changed: changed.length, unchanged: unchanged.length };
      const eventFields = Object.fromEntries(PI_SNAPSHOT_FIELDS.map((field) => [field, 0]));
      for (const entry of changed) for (const field of entry.fields) eventFields[field] += 1;
      for (const field of PI_SNAPSHOT_FIELDS) byField[field] += eventFields[field];
      counts.added += eventCounts.added; counts.removed += eventCounts.removed; counts.changed += eventCounts.changed; counts.unchanged += eventCounts.unchanged;
      let priceChangeCount = 0;
      for (const entry of changed) {
        const change = entry.priceChange; if (!change) continue;
        priceChangeCount += 1; price.changes += 1;
        if (change.amountDelta != null && change.amountDelta > 0) price.increases += 1;
        if (change.amountDelta != null && change.amountDelta < 0) price.decreases += 1;
        if (change.currencyChanged) price.currencyChanges += 1;
        if (change.periodChanged) price.periodChanges += 1;
        if (change.appeared) price.appeared += 1;
        if (change.disappeared) price.disappeared += 1;
      }
      events.push({
        snapshotId: snap.snapshotId, sourceId: snap.sourceId, observedAt: snap.observedAt, recordedAt: snap.recordedAt, baseline: !prev,
        counts: eventCounts, changedFields: eventFields, priceChangeCount,
        added: added.map((item) => item.trackKey), removed: removed.map((item) => item.trackKey),
        changed: changed.map((entry) => ({ trackKey: entry.trackKey, fields: entry.fields })),
      });
    }
    return {
      projectId, generatedAt: now(),
      filters: { projectId, sourceId: source ? source.id : null, trackKey: keyFilter, competitor: compFilter, from: fromIso, to: toIso },
      snapshots: { included: included.length, baselines: events.filter((event) => event.baseline).length },
      counts, byField, price, events, latest: events.length ? events[events.length - 1] : null,
      note: `${PI_SNAPSHOT_NOTE} Changes compare each recorded snapshot with the previous recorded snapshot of the same source; a window filters which snapshot diffs are counted, not the baseline.`,
    };
  }
  backlogLinkage({ projectId = null, sourceId = null, trackKey = null } = {}) {
    this.#project(projectId);
    const source = this.#optionalSource(projectId, sourceId);
    const keyFilter = trackKey == null ? null : text(trackKey, 'trackKey', 160, true);
    const snapshots = this.#snapshots(projectId);
    const opportunities = this.db.prepare('SELECT * FROM product_opportunities WHERE project_id = ? ORDER BY created_at ASC, rowid ASC').all(projectId).map((r) => this.#oppView(r));
    const byObservation = new Map(); const unlinkedOpportunities = [];
    for (const opp of opportunities) {
      if (!opp.observationId) { unlinkedOpportunities.push(opp); continue; }
      const list = byObservation.get(opp.observationId) ?? []; list.push(opp); byObservation.set(opp.observationId, list);
    }
    const tracks = new Map();
    for (const snap of snapshots) {
      if (source && snap.sourceId !== source.id) continue;
      for (const item of snap.items) {
        if (keyFilter && item.trackKey !== keyFilter) continue;
        const key = `${snap.sourceId}\u0000${item.trackKey}`;
        let track = tracks.get(key);
        if (!track) { track = { sourceId: snap.sourceId, trackKey: item.trackKey, observations: [] }; tracks.set(key, track); }
        track.observations.push({
          observationId: item.id, snapshotId: snap.snapshotId, observedAt: snap.observedAt, competitor: item.competitor, category: item.category,
          statement: item.statement, priceAmount: item.priceAmount, priceCurrency: item.priceCurrency, pricePeriod: item.pricePeriod,
          verificationStatus: item.verificationStatus, linkedOpportunityIds: (byObservation.get(item.id) ?? []).map((opp) => opp.id),
        });
      }
    }
    const trackList = [...tracks.values()].sort((a, b) => compareText(a.sourceId, b.sourceId) || compareText(a.trackKey, b.trackKey));
    let trackedObservationCount = 0;
    for (const track of trackList) {
      track.observations.sort((a, b) => compareText(a.observedAt, b.observedAt) || compareText(a.observationId, b.observationId));
      const ids = new Set(track.observations.flatMap((obs) => obs.linkedOpportunityIds));
      track.opportunities = opportunities.filter((opp) => ids.has(opp.id));
      track.linkedOpportunityIds = track.opportunities.map((opp) => opp.id);
      track.latestObservationId = track.observations[track.observations.length - 1].observationId;
      track.decisionCounts = { proposed: 0, reviewing: 0, accepted: 0, rejected: 0, archived: 0 };
      for (const opp of track.opportunities) track.decisionCounts[opp.status] += 1;
      let latest = null;
      for (const opp of track.opportunities) {
        if (!opp.decidedAt) continue;
        if (!latest || opp.decidedAt > latest.decidedAt || (opp.decidedAt === latest.decidedAt && compareText(opp.id, latest.id) > 0)) latest = opp;
      }
      track.latestDecision = latest ? { opportunityId: latest.id, status: latest.status, ownerDecision: latest.ownerDecision, decidedBy: latest.decidedBy, decidedAt: latest.decidedAt } : null;
      trackedObservationCount += track.observations.length;
    }
    const direct = [];
    if (!keyFilter) {
      const rows = this.db.prepare('SELECT * FROM product_observations WHERE project_id = ? ORDER BY created_at ASC, rowid ASC').all(projectId);
      for (const row of rows) {
        const view = this.#obsView(row);
        if (view.snapshotId) continue;
        if (source && view.sourceId !== source.id) continue;
        const linked = byObservation.get(view.id) ?? []; if (!linked.length) continue;
        direct.push({
          observationId: view.id, sourceId: view.sourceId, observedAt: view.createdAt, competitor: view.competitor, category: view.category,
          statement: view.statement, verificationStatus: view.verificationStatus, linkedOpportunityIds: linked.map((opp) => opp.id), opportunities: linked,
        });
      }
    }
    const linkedIds = new Set();
    for (const track of trackList) for (const id of track.linkedOpportunityIds) linkedIds.add(id);
    for (const item of direct) for (const id of item.linkedOpportunityIds) linkedIds.add(id);
    return {
      projectId, generatedAt: now(), filters: { projectId, sourceId: source ? source.id : null, trackKey: keyFilter },
      tracks: trackList, direct, unlinkedOpportunities,
      totals: {
        tracks: trackList.length, trackedObservations: trackedObservationCount, directObservations: direct.length,
        linkedOpportunities: linkedIds.size, unlinkedOpportunities: unlinkedOpportunities.length, opportunities: opportunities.length,
      },
      note: 'Read-only explicit observation_id linkage. Reading this view never creates opportunities, work items or mandatory work; accepted or rejected owner decisions remain owner decisions only.',
    };
  }
  capabilities() {
    return {
      manualOnly: true, networkCalls: false, scheduler: false, automaticWork: false,
      snapshotDiff: true, priceHistory: true, changeSummary: true, backlogLinkage: true,
      snapshotMetadataStorage: 'evidence_excerpt versioned JSON envelope (no migration)',
      collectionMethods: [...PI_COLLECTION_METHODS], note: PI_SNAPSHOT_NOTE,
    };
  }

  #oppRow(id) { return this.db.prepare('SELECT * FROM product_opportunities WHERE id = ?').get(id) ?? null; }
  #oppView(r) {
    return {
      id: r.id, projectId: r.project_id, observationId: r.observation_id ?? null, title: r.title, rationale: r.rationale,
      proposedExperiment: r.proposed_experiment ?? null, status: r.status, ownerDecision: r.owner_decision ?? null, decidedBy: r.decided_by ?? null,
      decidedAt: r.decided_at ?? null, createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at,
    };
  }
  createOpportunity({ projectId, observationId = null, title, rationale, proposedExperiment = null } = {}) {
    this.#project(projectId);
    if (observationId) { const obs = this.#obsRow(observationId); if (!obs || obs.project_id !== projectId) throw new Error('observation not found in the explicit project'); }
    const id = `piopp_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare('INSERT INTO product_opportunities (id,project_id,observation_id,title,rationale,proposed_experiment,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(id, projectId, observationId, text(title, 'title', 240, true), text(rationale, 'rationale', 6000, true), text(proposedExperiment, 'proposedExperiment', 4000), 'proposed', 'owner', at, at);
    return this.#oppView(this.#oppRow(id));
  }
  listOpportunities({ projectId = null, status = null } = {}) {
    let sql = 'SELECT * FROM product_opportunities WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (status) { sql += ' AND status = ?'; args.push(status); }
    sql += ' ORDER BY updated_at DESC LIMIT 500';
    return this.db.prepare(sql).all(...args).map((r) => this.#oppView(r));
  }
  decideOpportunity(id, { status, ownerDecision = null, decidedBy = 'owner' } = {}) {
    const row = this.#oppRow(id); if (!row) throw new Error('opportunity not found');
    if (!['proposed','reviewing','accepted','rejected','archived'].includes(status)) throw new Error('invalid opportunity status');
    if (['accepted','rejected'].includes(status) && !text(ownerDecision, 'ownerDecision', 4000, true)) throw new Error('ownerDecision is required when accepting/rejecting an opportunity');
    const at = now();
    this.db.prepare('UPDATE product_opportunities SET status=?, owner_decision=?, decided_by=?, decided_at=?, updated_at=? WHERE id=?').run(status, text(ownerDecision, 'ownerDecision', 4000), text(decidedBy, 'decidedBy', 160), ['accepted','rejected','archived'].includes(status) ? at : null, at, id);
    return this.#oppView(this.#oppRow(id));
  }
  summary({ projectId } = {}) {
    this.#project(projectId);
    const sources = this.listSources({ projectId }); const observations = this.listObservations({ projectId }); const opportunities = this.listOpportunities({ projectId });
    const byCategory = {}; const byVerification = {}; for (const o of observations) { byCategory[o.category] = (byCategory[o.category] ?? 0) + 1; byVerification[o.verificationStatus] = (byVerification[o.verificationStatus] ?? 0) + 1; }
    const byOpportunityStatus = {}; for (const o of opportunities) byOpportunityStatus[o.status] = (byOpportunityStatus[o.status] ?? 0) + 1;
    return { projectId, sources: sources.length, observations: observations.length, byCategory, byVerification, opportunities: opportunities.length, byOpportunityStatus, note: 'Source-tracked observations only; no inferred missing capability is treated as proof, and unverified observations never become mandatory work.' };
  }
  landscape({ projectId } = {}) {
    this.#project(projectId); const sources = this.listSources({ projectId }); const observations = this.listObservations({ projectId });
    const bySource = {}; for (const s of sources) bySource[s.id] = { ...s, observationCount: observations.filter((o) => o.sourceId === s.id).length, observations: observations.filter((o) => o.sourceId === s.id) };
    const competitors = {};
    for (const o of observations) { const key = o.competitor || 'unattributed'; if (!competitors[key]) competitors[key] = []; competitors[key].push({ id: o.id, category: o.category, statement: o.statement, verificationStatus: o.verificationStatus, confidence: o.confidence, sourceId: o.sourceId }); }
    return { projectId, sources: Object.values(bySource), competitors, note: 'Competitor views are grouped only from explicitly recorded observations; missing evidence is not proof of absence.' };
  }
}
