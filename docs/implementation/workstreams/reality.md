# V5 Engineering Reality — manual local-run receipt ingestion

**Status:** BUILT + scoped unit tests passing; API/UI wiring handed off below; not merged.

**Branch:** `swarm/reality` · **Worktree:** `.worktrees/worker-13-reality`

**Exclusive scope:**
- `packages/shall-product/src/reality.js`
- `packages/shall-product/test/reality.test.js`
- `docs/implementation/workstreams/reality.md`

## 1. Gap addressed

Reality evidence was a free-form manual evidence record. The engine could not record the
structured facts of a local command/test/browser run (exact command, explicit exit code,
output digest/excerpt, environment, timestamp, provenance, TTL) or keep a failed run visible
without accidentally counting it as passing evidence. Dedupe and an explicit link from a failed
run to a capability incident were also absent.

This slice adds an **explicit, caller-supplied receipt ingestion API**. It remains manual
evidence: the service never executes commands, launches a browser, reads files, runs a
watcher or makes a network request. Every receipt fact is supplied by the caller; nothing is
inferred from a missing value and no success is fabricated.

## 2. New service API (`RealityService`)

### `ingestReceipt(capabilityId, input)` → `{ receipt, deduped, capability }`

`receipt` is the stored receipt view, `deduped` is `true` only for an identical replay and
`capability` is the freshly assessed capability after ingestion (unchanged for dedupe).

**Input (all keys whitelisted; any unknown key is rejected):**

| Field | Required | Rules |
|---|---|---|
| `kind` | yes | `'command'`, `'test'` or `'browser_run'` |
| `command` | yes | non-empty text, max 2000 chars (trimmed) |
| `exitCode` | yes | integer `0..255`; `0` = passed, any non-zero = failed. Missing/null/string is rejected, never defaulted |
| `outputDigest` | yes | SHA-256 hex digest (64 hex chars, optional `sha256:` prefix, case-insensitive); normalized to `sha256:<lowercase hex>` |
| `outputExcerpt` | yes | non-empty text, max 4000 chars (trimmed); caller-provided excerpt, never generated or truncated by the service |
| `observedAt` | yes | ISO timestamp; earlier is allowed, later than now + 5 minutes is rejected |
| `sourceRevision` | no | max 200 chars; defaults to the capability's current revision when omitted; explicit `null` allowed |
| `environment` | no | max 160 chars; defaults to the capability's environment when omitted; explicit `null` allowed |
| `freshnessTtlSeconds` | no | integer `1..31536000`; default `604800` |
| `confidence` | no | finite number `0..1`; default `0.8` |
| `dimension` | no | one of `REALITY_DIMENSIONS`; default depends on `kind` |
| `evidenceType` | no | must be allowed for `kind` (table below); default depends on `kind` |
| `provenance` | yes | object with exactly `{ source, recordedBy, note? }`: `source` and `recordedBy` are required text (max 160), `note` optional text (max 1000) |
| `incident` | no | only allowed when `exitCode !== 0`: object with exactly `{ state, reason }`, `state` in `'degraded' \| 'regressed'`, `reason` required text max 2000 |

**Kind → evidence mapping:**

| `kind` | Default `dimension` | Default `evidenceType` | Allowed `evidenceType` values |
|---|---|---|---|
| `command` | `implementation` | `build_output` | `build_output`, `api_verification`, `runtime_health` |
| `test` | `implementation` | `test_execution` | `test_execution` |
| `browser_run` | `runtime` | `browser_trace` | `browser_trace`, `browser_screenshot`, `synthetic_workflow` |

An explicit `dimension` may be any valid matrix dimension; the existing matrix rules still
gate state progression (for example, a passing test receipt only reaches `test_passing` when
requirements, implementation and integration evidence are all fresh — it cannot skip a gate).

**Receipt view fields:**

`id`, `capabilityId`, `kind`, `status` (`'passed' | 'failed'`), `command`, `exitCode`,
`outputDigest`, `outputExcerpt`, `observedAt`, `sourceRevision`, `environment`, `provenance`,
`dimension`, `evidenceType`, `evidenceId` (null for failures), `countsAsEvidence` (true only
for passed receipts), `confidence`, `freshnessTtlSeconds`, `expiresAt`, `stale`,
`staleReasons`, `incident` (`{ state, reason, at }` or null), `createdAt`.

### Read API

- `getReceipt(id)` → receipt view or `null` (also `null` for a non-string/empty id).
- `listReceipts(capabilityId, { status = null, incidentLinked = false } = {})` → receipt views
  ordered by `observed_at DESC, rowid DESC`, limit 1000. `status` must be `'passed'`, `'failed'`
  or null; `incidentLinked` must be boolean. Unknown capability throws `capability not found`.

### Exports

`REALITY_RECEIPT_KINDS = ['command','test','browser_run']` (existing exports unchanged).

## 3. Behaviour and safety

### Passed receipt (`exitCode === 0`)

- In one SQLite `SAVEPOINT`, inserts a normal `reality_evidence` row and the `reality_receipts`
  row, then updates capability `updated_at`.
- Evidence row: `reference = 'receipt://<receiptId>'`, `dimension`, `evidenceType`,
  `observedAt`, `sourceRevision`, `environment`, `confidence`, `freshnessTtlSeconds`,
  `verified_by = provenance.recordedBy`, factual summary naming the command exit code and digest.
  The evidence id is returned as `receipt.evidenceId`.
- Because this is a normal evidence row, all existing behaviour is preserved: seven-dimension
  state derivation, TTL/revision/environment staleness, `SHOW ME PROOF`, requirement blockers,
  freshness counts, confidence mean, readiness and incident override.
- No arbitrary shell command is executed, no output is read from a file/URL, no network access,
  no background refresh. Exit code `0` means only "the caller recorded exit code 0".

### Failed receipt (`exitCode !== 0`)

- Stores the receipt row **only**. It never creates a `reality_evidence` row, so a failure can
  never satisfy a dimension/evidence-type gate or be counted as passing proof.
- `countsAsEvidence: false`, `evidenceId: null`; capability state is unchanged unless the caller
  explicitly supplies `incident`.
- Failures remain visible through `listReceipts(capabilityId, { status: 'failed' })` and
  `getReceipt(id)`. `proof()` is intentionally unchanged (it still returns evidence only).

### TTL / revision / environment staleness

- Receipt views compute `expiresAt = observedAt + freshnessTtlSeconds` and the same `stale` /
  `staleReasons` names as evidence: `ttl_expired`, `source_revision_changed`,
  `environment_changed` (revision mismatch uses truthy current revision; environment mismatch
  only when both sides are non-null). The linked evidence row gets the identical verdict from
  existing assessment code.
- Stale receipts remain listed with reasons but never contribute fresh coverage. Updating the
  capability revision/environment via existing `setRevision` does not rewrite receipts.
- After a revision/environment change, an old receipt cannot be silently relabelled: replaying it
  with changed `sourceRevision`/`environment` conflicts (see dedupe). Omitted revision/environment
  defaults use the capability's **current** values, so clients should send the original explicit
  values when replaying.

### Dedupe and conflict

- Deterministic id: `rr_` + first 20 hex chars of
  `sha256('shall-reality-receipt-v1' NUL capabilityId NUL kind NUL command NUL exitCode NUL outputDigest NUL observedAt)`.
- Natural identity = `(capabilityId, kind, command, exitCode, outputDigest, observedAt)`. It does
  not include excerpt, TTL, confidence, provenance, revision, environment, dimension,
  evidenceType or incident.
- Same id + the **entire normalized payload identical** → no writes; returns existing receipt
  with `deduped: true` and current capability. An identical replay does not re-raise an incident.
- Same id + any changed payload value (e.g. excerpt, TTL, confidence, provenance, environment,
  sourceRevision, dimension, evidenceType, incident) → throws
  `receipt already recorded with different values` and writes nothing.
- A distinct `observedAt`, digest, exit code, kind or capability produces a distinct receipt id
  and is a new receipt/evidence row (a new run).

### Incident linkage

- Only a failed receipt can carry `incident`. When present, ingestion updates the capability's
  existing incident columns exactly like `reportIncident` (`state`, `reason`, `incident_at = now`),
  so the existing override/readiness behaviour is preserved.
- Capability `incident.reason` is recorded as `<reason> [receipt <receiptId>]` for traceability.
  The receipt keeps the original reason plus `state`/`at` in `receipt.incident`.
- `clearIncident` still clears the capability incident and state is recomputed from evidence.
  The receipt's historical incident link stays visible; replaying that receipt after clearing
  is a dedupe no-op and does **not** re-raise the incident.
- A passed receipt with `incident` is rejected (`incident can only be linked to a failed receipt`).
- An unlinked failed receipt leaves the capability's incident/state untouched.

### Storage / schema (no migration file in this scope)

The service lazily runs `CREATE TABLE IF NOT EXISTS reality_receipts` plus its index on the first
receipt call (`ingestReceipt` / `getReceipt` / `listReceipts`); existing service paths do not run
DDL. This keeps the increment inside the exclusive file scope. Follow-up: move the DDL into
`packages/shall-store/migrations/0062_reality_receipts.sql` (next free number after 0061) and then
the lazy `IF NOT EXISTS` is a harmless no-op (or can be removed).

```sql
CREATE TABLE IF NOT EXISTS reality_receipts (
  id TEXT PRIMARY KEY,
  capability_id TEXT NOT NULL REFERENCES reality_capabilities(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('command','test','browser_run')),
  status TEXT NOT NULL CHECK (status IN ('passed','failed')),
  command TEXT NOT NULL,
  exit_code INTEGER NOT NULL CHECK (exit_code >= 0 AND exit_code <= 255),
  output_digest TEXT NOT NULL,
  output_excerpt TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  source_revision TEXT,
  environment TEXT,
  provenance_json TEXT NOT NULL,
  freshness_ttl_seconds INTEGER NOT NULL CHECK (freshness_ttl_seconds > 0 AND freshness_ttl_seconds <= 31536000),
  confidence REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  dimension TEXT NOT NULL,
  evidence_type TEXT NOT NULL,
  evidence_id TEXT REFERENCES reality_evidence(id) ON DELETE SET NULL,
  incident_state TEXT CHECK (incident_state IN ('degraded','regressed')),
  incident_reason TEXT,
  incident_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reality_receipts_capability ON reality_receipts(capability_id, observed_at);
```

`DELETE FROM reality_capabilities` cascades to receipts and evidence; the FK on `evidence_id`
is `ON DELETE SET NULL`. Verified with an ad-hoc in-memory delete check (counts 0/0/0).

## 4. Handoff: API and UI wiring (intentionally not edited here)

### API (`apps/local-runtime/src/app.js`)

Add beside the existing Reality routes, copying their project-scope/existence checks:

```js
app.post('/api/v1/reality/capabilities/:id/receipts', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  try {
    const cap = reality.get(c.req.param('id')); if (!cap) return c.json({ error: 'capability not found' }, 404);
    if (body.projectId && body.projectId !== cap.projectId) return c.json({ error: 'capability not found in the explicit project' }, 404);
    const { projectId: _ignored, ...receipt } = body;
    const result = reality.ingestReceipt(cap.id, receipt);
    return c.json(result, result.deduped ? 200 : 201);
  } catch (error) { return productError(c, error); }
});
app.get('/api/v1/reality/capabilities/:id/receipts', (c) => {
  const cap = reality.get(c.req.param('id')); const projectId = c.req.query('projectId') ?? null;
  if (!cap || (projectId && cap.projectId !== projectId)) return c.json({ error: 'capability not found in the explicit project' }, 404);
  try {
    return c.json({ capabilityId: cap.id, receipts: reality.listReceipts(cap.id, {
      status: c.req.query('status') || null,
      incidentLinked: c.req.query('incidentLinked') === '1',
    }) });
  } catch (error) { return productError(c, error); }
});
app.get('/api/v1/reality/receipts/:receiptId', (c) => {
  const receipt = reality.getReceipt(c.req.param('receiptId'));
  return receipt ? c.json(receipt) : c.json({ error: 'receipt not found' }, 404);
});
```

- Important: strip `projectId` before calling `ingestReceipt` (the service whitelist rejects
  unknown fields). `productError` maps validation errors to 400 as with existing routes.
- Suggested API tests: 201 new receipt; 200 identical replay with `deduped:true`; 400 malformed
  receipt (missing exitCode/digest/provenance, unknown key); 404 foreign/missing capability;
  revision change makes receipt + linked evidence stale; failed receipt leaves capability state
  unchanged and incident only when supplied; filter routes return failed/incident-linked receipts.

### UI (`apps/local-runtime/src/v3-client.js`, Reality view)

- In `loadReality()`, add per-capability **Record receipt** and **Receipts** buttons. A receipt
  modal collects explicit `kind` (command/test/browser_run), `command`, `exitCode` (number input
  required — do not default to 0), `outputDigest`, `outputExcerpt`, `observedAt`, optional
  `sourceRevision`/`environment` prefilled from the capability, `freshnessTtlSeconds`,
  `confidence`, `provenance.source`/`recordedBy`/`note`, optional dimension/evidenceType and
  (only when exitCode !== 0) incident state/reason. No automatic runner or capture; the owner
  pastes facts from their own local terminal/browser run.
- POST the modal to the new receipts route and show `receipt.status`, `deduped`, `stale` /
  `staleReasons`, `evidenceId`, and the recomputed capability state. On HTTP 409/400 surface the
  conflict/validation message; on dedupe say "already recorded — no duplicate evidence added".
- Render `listReceipts` (including failed receipts, which are not in `proof.proof`) as a small
  table: kind, status passed/failed, exit code, command, observedAt, digest, provenance, TTL /
  stale reasons, incident badge when linked. Offer status filters using the route query.
- Show an explicit caveat in the modal/table: "Owner-supplied local receipt — recorded, not
  independently verified; command was not run by this service." Render digest in monospace and
  remember output may contain secrets: owner must redact the excerpt before saving.
- Existing evidence/proof/incident UI keeps working unchanged. No HTML/browser QA was performed
  for these proposed surfaces in this worker scope.

## 5. Tests and evidence

Environment: Node v24.15.0, run from the assigned worktree root.

| Command | Result |
|---|---|
| `node --check packages/shall-product/src/reality.js` | OK |
| `node --test packages/shall-product/test/reality.test.js` | **10 tests, 10 pass, 0 fail** — 4 pre-existing + 6 new |
| `npm test --workspace @shall/shall-product` | **121 tests, 121 pass, 0 fail** |
| `node --test apps/local-runtime/test/v5-reality-api.test.js` | **1 test, 1 pass** (existing HTTP regression unchanged) |

New tests in `packages/shall-product/test/reality.test.js`:

1. `reality receipts: a passing local test receipt becomes fresh evidence and moves the matrix`
   — valid test receipt, evidence fields/reference/digest normalization, matrix connected →
   test_passing, proof/list/get round-trip.
2. `reality receipts: explicit receipt fields are validated and rejected writes leave no state behind`
   — missing/invalid exitCode, digest, excerpt, timestamps, TTL, confidence, dimension,
   evidenceType, provenance, incident; unknown keys; rejected writes leave zero receipts/evidence.
3. `reality receipts: TTL, revision and environment changes make receipts stale and replay cannot relabel an old run`
   — revision and environment mismatch mark receipt + evidence stale with reasons; old run
   replay with new revision conflicts; fresh receipt at new revision/env recovers; TTL expiry
   blocks advancement.
4. `reality receipts: identical ingestion dedupes, changed payload conflicts, and distinct runs stay distinct`
   — identical replay dedupes with no extra row, changed excerpt/TTL/confidence/provenance/env/
   dimension conflicts, new observedAt or capability is distinct, filters work.
5. `reality receipts: failed runs never count as passing evidence and can link explicitly to an incident`
   — failed receipt leaves state/evidence unchanged and `countsAsEvidence:false`; explicit
   incident is linked with receipt id in reason; clear incident recomputes state; replay does
   not re-raise; failed-only capability never reaches test_passing.
6. `reality receipts: command, test and browser-run kinds map to kind-appropriate evidence without bypassing the matrix`
   — default/override dimension+evidenceType mapping, state transitions through runtime/
   journey, invalid kind/evidenceType combos rejected.

Also ran an ad-hoc in-memory cascade check: deleting a capability removed its evidence and
receipt rows (FK cascade with `evidence_id ON DELETE SET NULL` works).

Not run here: full workspace suite, new API/UI tests (routes/UI are a handoff, not edited),
browser/axe QA.

## 6. Limits / follow-ups

- **Manual only:** caller-supplied facts; no execution, browser automation, log capture, file
  reading, watcher, scheduled refresh, network or independent attestation. `verifiedBy` /
  provenance is a recorded label, not an identity check. Exit code `0` does not prove test output
  content; digest is stored as supplied and the excerpt is not verified against it.
- **No redaction/DLP:** `command` and `outputExcerpt` are stored as provided; output can contain
  secrets. Owner must redact before recording (document in UI). No size beyond 2000/4000 chars.
- **No delete/edit API:** receipts are append-only records; no retention/purge endpoint was added.
  Capability/project deletion still cascades at the DB level.
- **Lazy DDL:** table is created by the service rather than a migration file (scope limit); a
  follow-up migration (0062) is recommended. `proof()` does not include failed receipts; UI/API
  must call `listReceipts` to show them.
- **Dedupe is natural-identity based:** distinct timestamps or digests create distinct receipts and
  fresh evidence rows; there is no separate idempotency key or cooldown. Replaying after a
  revision/env change requires explicit original values or it conflicts (safe, but callers must
  persist them).
- **Incident linkage is explicit only:** a failed receipt without `incident` never changes
  capability/incident state. Linking overwrites any existing incident reason via the same
  semantics as `reportIncident`; clearing is still manual.
- **No shared docs/roadmap/register updates** and no HTTP/UI/migrations in this worker scope; the
  Lead integrates and updates shared docs honestly after wiring.
