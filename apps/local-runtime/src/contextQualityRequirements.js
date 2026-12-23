// V10 SW-566-F1 / SW-569 — persisted prompt requirements -> Context Quality
// requirement observations.
//
// Context Quality used to receive no current requirements, so a real
// prompt_requirements row could not be compared with ContextManager memory.
// This module is the read-only bridge from the canonical traceability rows to
// the adapter's `currentRequirements` input.
//
// Hard boundaries:
//   - READ ONLY: exactly two SELECTs (owner lookup + requirement lookup). No
//     mutation, no lazy expiry write, no history write, no auto-apply.
//   - NO REQUEST INPUT: callers pass a server-side db handle only. Nothing in
//     this module reads a request, query string, header or client-supplied
//     workspace/project/requirement list.
//   - SCOPE: a requirement keeps the persisted prompt_requirements.project_id
//     as its quality scope. It can therefore only override or cover memory in
//     that same project scope; it is never promoted to a workspace/global rule.
//     The project -> workspace join is a validity check, not a broader scope
//     claim: prompt_requirements has no workspace column.
//   - AUTHORITY: only a requirement whose prompt run was initiated by the
//     instance owner (the same first platform_admin/org_owner row that
//     IdentityService.bootstrapOwner selects) is `authorized: true`. Other
//     persisted requirements are still observed as ignored `not_authorized`
//     ids, never as current owner requirements.
//   - NO RAW TEXT in the result: `wording` is placed on the adapter input only
//     so the adapter can derive its SHA-256 contentHash. The adapter drops it
//     from its input/report/provenance. This module never returns `wording`
//     in its provenance metadata.
//   - NO INVENTED STATE: prompt_requirements has no expiry, revoked or stale
//     column. Only the persisted `superseded` status retires a requirement;
//     age alone is never treated as staleness. Unknown/unsupported statuses
//     are skipped and counted, not mapped to an invented status.

import { ContextQualityAdapterError } from './contextQualityAdapter.js';

export const CONTEXT_QUALITY_REQUIREMENT_SOURCE = 'prompt_requirements';

/** Persisted prompt_requirements statuses that still describe a current requirement. */
export const CONTEXT_QUALITY_CURRENT_REQUIREMENT_STATUSES = Object.freeze([
  'pending', 'implemented', 'tested', 'verified', 'blocked',
]);

/** Quality-core requirement statuses mapped from persisted prompt_requirements.status. */
export const CONTEXT_QUALITY_REQUIREMENT_STATUS_MAP = Object.freeze({
  pending: 'current',
  implemented: 'current',
  tested: 'current',
  verified: 'current',
  blocked: 'current',
  superseded: 'superseded',
});

const SAFE_REQUIREMENT_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;
const MAX_REQUIREMENT_TOPIC_CHARS = 200;

class ContextQualityRequirementsError extends ContextQualityAdapterError {
  constructor(code, message) {
    super(code, message);
    this.name = 'ContextQualityRequirementsError';
  }
}

function parseJsonRecord(raw) {
  if (typeof raw !== 'string' || raw === '') return null;
  try {
    const value = JSON.parse(raw);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function instanceOwnerUserId(db) {
  try {
    const row = db.prepare(
      "SELECT id FROM users WHERE role IN ('platform_admin','org_owner') ORDER BY rowid ASC LIMIT 1",
    ).get();
    return typeof row?.id === 'string' && row.id !== '' ? row.id : null;
  } catch {
    return null;
  }
}

/**
 * Read the persisted prompt requirements that the owner Context Quality route
 * can truthfully observe.
 *
 * @param {object} db read-only SQLite handle exposing prepare()
 * @param {object} [options] { ownerUserId?, limit? }
 *   ownerUserId defaults to the instance bootstrap owner (same selection as
 *   IdentityService.bootstrapOwner). Retained as an explicit seam for tests.
 * @returns {Readonly<{source:string, observed:true, requirements:object[],
 *   total:number, skipped:object}>}
 */
export function loadContextQualityRequirements(db, { ownerUserId = null, limit = null } = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new ContextQualityRequirementsError('context_quality/invalid_db', 'db must expose prepare()');
  }
  if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 5000)) {
    throw new ContextQualityRequirementsError('context_quality/invalid_inputs', 'limit must be null or an integer from 1 to 5000');
  }
  const owner = typeof ownerUserId === 'string' && ownerUserId !== '' ? ownerUserId : instanceOwnerUserId(db);

  let rows;
  try {
    const statement = db.prepare(`
      SELECT r.id AS id,
             r.prompt_id AS prompt_id,
             r.project_id AS project_id,
             r.requirement_key AS requirement_key,
             r.wording AS wording,
             r.status AS status,
             r.updated_at AS updated_at,
             p.project_id AS prompt_project_id,
             p.context_json AS prompt_context_json,
             p.metadata_json AS prompt_metadata_json,
             pr.workspace_id AS workspace_id
        FROM prompt_requirements r
        JOIN prompt_runs p ON p.id = r.prompt_id
        JOIN projects pr ON pr.id = r.project_id
        JOIN workspaces w ON w.id = pr.workspace_id
       WHERE p.project_id = r.project_id
       ORDER BY r.created_at ASC, r.rowid ASC
       ${limit === null ? '' : 'LIMIT ?'}
    `);
    rows = limit === null ? statement.all() : statement.all(limit);
  } catch {
    throw new ContextQualityRequirementsError(
      'context_quality/requirements_read_failed',
      'could not read persisted prompt requirements',
    );
  }

  const requirements = [];
  const skipped = { invalidRow: 0, unsupportedStatus: 0 };
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || !SAFE_REQUIREMENT_ID.test(row.id)) {
      skipped.invalidRow += 1;
      continue;
    }
    if (typeof row.project_id !== 'string' || row.project_id === ''
      || row.project_id !== row.prompt_project_id
      || typeof row.workspace_id !== 'string' || row.workspace_id === '') {
      skipped.invalidRow += 1;
      continue;
    }
    if (typeof row.wording !== 'string') {
      skipped.invalidRow += 1;
      continue;
    }
    const text = row.wording.trim();
    if (text === '' || text.length > 4000) {
      skipped.invalidRow += 1;
      continue;
    }
    const mappedStatus = CONTEXT_QUALITY_REQUIREMENT_STATUS_MAP[row.status];
    if (mappedStatus === undefined) {
      skipped.unsupportedStatus += 1;
      continue;
    }

    const promptContext = parseJsonRecord(row.prompt_context_json);
    const initiator = typeof promptContext?.initiatingUserId === 'string' && promptContext.initiatingUserId !== ''
      ? promptContext.initiatingUserId
      : null;
    const authorized = owner !== null && initiator === owner;

    // Only persisted fields are forwarded. `scope` is the requirement row's
    // own project_id; no workspace/global scope is inferred for it.
    const requirement = {
      id: row.id,
      text,
      scope: { projectId: row.project_id },
      sourceRef: `prompt_requirement:${row.id}`,
      authorized,
    };
    const topic = typeof row.requirement_key === 'string' ? row.requirement_key.trim() : '';
    if (topic !== '' && topic.length <= MAX_REQUIREMENT_TOPIC_CHARS) requirement.topic = topic;
    if (authorized) requirement.authorizedBy = 'owner';
    if (typeof row.updated_at === 'string' && row.updated_at !== '') requirement.updatedAt = row.updated_at;
    if (mappedStatus === 'superseded') requirement.status = 'superseded';
    requirements.push(requirement);
  }

  return Object.freeze({
    source: CONTEXT_QUALITY_REQUIREMENT_SOURCE,
    observed: true,
    requirements: Object.freeze(requirements),
    total: requirements.length,
    skipped: Object.freeze({ ...skipped }),
  });
}

/**
 * The adapter inputs this observation contributes. `currentRequirements` is
 * always an array when the caller actually observed the persisted table, so an
 * empty table is an observed zero rather than "not observed".
 */
export function contextQualityRequirementInputs(observation) {
  return {
    currentRequirements: observation.requirements,
    requirementSource: observation.source,
  };
}
