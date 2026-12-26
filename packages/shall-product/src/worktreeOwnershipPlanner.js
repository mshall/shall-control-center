// Deterministic worktree ownership and safe cleanup planner (PURE, unwired).
//
// Task: DEVICE-B-WORKTREE-OWNERSHIP-PLANNER · tree tree-5b69afa374319480
// Founder distributed Git addendum sections 4-6 plus active Device B development.
//
// What this module does
// ---------------------
// planWorktreeOwnership({ now, tasks, worktrees, leases, agents, policy })
// turns caller-supplied ownership records into a deterministic, explainable
// plan. It never executes anything: the returned report is deeply frozen and
// carries sideEffects: false, deletesAnything: false and autoMerge: false.
//
//   1. Per-task ownership assignment. For every non-terminal task the planner
//      resolves a target branch and one of four actions:
//        - reuse          an existing compatible worktree already owns it
//        - create_branch  a pinned existing worktree is compatible but sits on
//                         another branch; create/check out the target branch
//        - create_worktree no compatible worktree exists; a deterministic new
//                         worktree name and branch are planned
//        - blocked        conflicting, unknown or malformed ownership evidence
//      Reuse requires matching task/agent assignment, no lock, no current/lead
//      protection, no base drift and a valid ownership lease for active tasks.
//
//   2. Ownership conflicts. Duplicate task ids, two tasks on one branch or one
//      worktree, wrong task/agent/owner bindings, expired or stale leases,
//      missing/unverifiable lease expiry, missing or mismatched fencing tokens,
//      unknown agents, protected/locked/missing worktrees and base drift are
//      reported as conflicts plus per-task blocked reason codes. Conflicts are
//      derived only from the supplied records; no conflict history is invented.
//
//   3. Claims and parallel work. Only the claims the caller actually declares
//      (files and resource claims) are used. Claims are compared after a small
//      documented normalization (slash direction, leading "./", duplicate
//      slashes, trailing slash). No glob, directory, branch-name or history
//      inference is performed. Two unblocked tasks with overlapping claims are
//      either ordered by a dependency (dependency_ordered) or marked
//      must_serialize; independent claim-disjoint tasks are reported as
//      parallel-safe. Tasks blocked by ownership conflicts never appear in a
//      parallel group.
//
//   4. Dependency ordering. Completing (done/completed/merged/closed),
//      cancelled and missing dependencies are distinguished. Layers, waiting
//      tasks, missing edges, failed edges and cycles are reported. A task whose
//      non-terminal dependencies are still unfinished is "waiting" (it keeps
//      its ownership plan but startableNow is false). Missing, failed or
//      cyclic dependencies block the task.
//
//   5. Conservative cleanup eligibility. A worktree is cleanup-eligible ONLY
//      when every one of these holds:
//        - it exists; it is not locked (locked === false, never unknown)
//        - it has no process reference
//        - it is clean INCLUDING untracked and ignored files, with explicit
//          evidence (clean === true, untracked === false, ignored === false,
//          no dirty/uncommitted flag or count)
//        - unpushedCommits === 0 exactly
//        - mergedIntoMain === true
//        - it is not current, not lead-reserved and not protected
//        - no non-terminal task claims it (assignedTask or branch/task claim)
//        - no active lease references it (unknown expiry counts as active)
//        - its assigned agent is not active/unknown
//        - lastActivityAt is known, not in the future, and at least
//          policy.cleanupMinAgeMs old
//      Dirtiness, unpushed commits, unmerged state, unknown state, locks,
//      processes, active tasks/leases, current/lead status and too-recent
//      activity can never be eligible. The plan only lists candidates; it
//      never deletes, prunes, resets or mutates.
//
//   6. Recovery suggestions. Expired leases, leases of terminal/missing tasks,
//      active tasks that lost their lease and base drift produce advisory
//      read-only suggestions (recovery.readOnly === true). They describe what
//      a human or an external authority could review; nothing is applied.
//
//   7. Fail closed. Unknown task status, missing owner/agent/device, unknown
//      agent, unknown pinned worktree, missing/ambiguous base, malformed
//      claims/dependencies, malformed ownership records and incomplete lease
//      evidence block assignment instead of guessing. Missing arrays produce
//      bounded warnings; malformed objects never crash the plan. Warnings are
//      deduplicated, deterministically sorted and capped by
//      policy.maxWarnings (warningCount and warningsTruncated are reported).
//
// Purity / determinism contract
// -----------------------------
//   - ZERO module imports. No fs, crypto, child_process, net, timers, random.
//   - The only time value read is the injected `now` (Date, epoch ms or an ISO
//     timestamp with an explicit zone/offset). The wall clock is never read.
//   - Caller objects are never mutated; the report is deeply frozen.
//   - Identical inputs produce byte-identical JSON regardless of the order of
//     tasks, worktrees, leases, agents or branches: every list uses a total
//     order and no report field references a positional index.
//
// Input shapes (documented contract)
// ----------------------------------
//   now: Date | number (epoch ms) | string (ISO 8601 with Z or offset)
//
//   policy?: {
//     cleanupMinAgeMs?: number,        // default 24h; invalid -> cleanup fails closed
//     maxWarnings?: number,            // default 50, clamped to 1..1000
//     worktreeNamePrefix?: string,     // default 'wt'
//     branchPrefix?: string,           // default 'swarm/'
//     protectedBranches?: string[],    // default ['main', 'master']
//     requireLeaseForActiveTasks?: boolean, // default true
//   }
//
//   tasks: [{
//     taskId, ownerId, agentId, deviceId, status,
//     branch?, baseCommit, files?: string[], claims?: string[],
//     dependencies?: string[], worktreeId?, fencingToken?, repoId?
//   }]
//     status: active | in_progress | in-progress | running | started | claimed |
//             in_review | in-review | review | assigned          (active)
//             planned | pending | queued | blocked | waiting | todo | draft
//                                                                 (waiting)
//             done | completed | merged | closed               (terminal ok)
//             cancelled | canceled | abandoned                (terminal failed)
//     Any other status is unknown and blocks the task.
//
//   worktrees: [{
//     id, repoId?, path?, branch, baseSha?, headSha?, exists?, deviceId?,
//     clean?, dirty?, untracked?, ignored?, untrackedCount?, ignoredCount?,
//     uncommitted?, unpushedCommits?, mergedIntoMain?, locked?,
//     lastActivityAt?, processRef?, processCount?,
//     assignedTask?, assignedAgent?, fencingToken?,
//     current?, isCurrent?, lead?, reservedForLead?, protected?,
//     baseDrift?, baseMatches?
//   }]
//
//   leases: [{
//     id | leaseId, ownerId, task | taskId, branch?, worktreeId?,
//     fencingToken?, expiresAt?, state? | status?
//   }]
//
//   agents: [ string | { id | agentId, ownerId?, deviceId?, active?, status? } ]
//
//   branches?: [ string | { name | branch, headSha?, baseSha?, locked?,
//                           protected?, ownerId?, taskId?, worktreeId? } ]
//
// Every output collection is sorted with a total order. See the tests beside
// this module for the exhaustive contract examples.

export const WORKTREE_OWNERSHIP_PLAN_SCHEMA = 'shall.worktree-ownership-plan.v1';
export const WORKTREE_OWNERSHIP_PLAN_VERSION = 1;
export const WORKTREE_OWNERSHIP_POLICY_VERSION = '1.0.0';

export const WORKTREE_OWNERSHIP_DEFAULT_POLICY = Object.freeze({
  cleanupMinAgeMs: 24 * 60 * 60 * 1000,
  maxWarnings: 50,
  worktreeNamePrefix: 'wt',
  branchPrefix: 'swarm/',
  protectedBranches: Object.freeze(['main', 'master']),
  requireLeaseForActiveTasks: true,
});

export const WORKTREE_OWNERSHIP_ACTIVE_TASK_STATUSES = Object.freeze([
  'active', 'in_progress', 'in-progress', 'running', 'started', 'claimed',
  'in_review', 'in-review', 'review', 'assigned',
]);
export const WORKTREE_OWNERSHIP_WAITING_TASK_STATUSES = Object.freeze([
  'planned', 'pending', 'queued', 'blocked', 'waiting', 'todo', 'draft',
]);
export const WORKTREE_OWNERSHIP_SUCCESS_TERMINAL_STATUSES = Object.freeze([
  'done', 'completed', 'merged', 'closed',
]);
export const WORKTREE_OWNERSHIP_FAILED_TERMINAL_STATUSES = Object.freeze([
  'cancelled', 'canceled', 'abandoned',
]);

const ACTIVE_TASK_STATUSES = new Set(WORKTREE_OWNERSHIP_ACTIVE_TASK_STATUSES);
const WAITING_TASK_STATUSES = new Set(WORKTREE_OWNERSHIP_WAITING_TASK_STATUSES);
const SUCCESS_TERMINAL_STATUSES = new Set(WORKTREE_OWNERSHIP_SUCCESS_TERMINAL_STATUSES);
const FAILED_TERMINAL_STATUSES = new Set(WORKTREE_OWNERSHIP_FAILED_TERMINAL_STATUSES);
const RELEASED_LEASE_STATES = new Set([
  'released', 'revoked', 'expired', 'cancelled', 'canceled', 'closed', 'free', 'inactive',
]);

export const WORKTREE_OWNERSHIP_CLEANUP_REASON_CODES = Object.freeze([
  'worktree_missing', 'protected_current', 'protected_lead', 'protected_flag',
  'worktree_locked', 'lock_state_unknown', 'process_active', 'worktree_not_clean',
  'worktree_cleanliness_unknown', 'unpushed_commits', 'unpushed_unknown',
  'not_merged_into_main', 'merge_state_unknown', 'active_task_assigned',
  'assigned_task_unknown', 'assigned_agent_active', 'assigned_agent_unknown',
  'active_lease', 'lease_expiry_unknown', 'active_task_claim', 'activity_unknown',
  'too_recent', 'activity_in_future', 'cleanup_policy_invalid',
  'ownership_graph_incomplete', 'branch_unknown',
]);

export class WorktreeOwnershipPlannerError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'WorktreeOwnershipPlannerError';
    this.code = code;
  }
}

/* ------------------------------------------------------------------------- */
/* Small pure helpers                                                         */
/* ------------------------------------------------------------------------- */

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function cmpStr(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function cmpNum(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function sortUniqueStrings(items) {
  return Array.from(new Set(items.filter((x) => typeof x === 'string'))).sort(cmpStr);
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (!Object.isFrozen(value)) Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}

function str(value) {
  if (typeof value !== 'string') return null;
  const t = value.trim();
  return t === '' ? null : t;
}

function hexOrNull(value) {
  if (typeof value !== 'string') return null;
  const t = value.trim().toLowerCase();
  return /^[0-9a-f]{7,64}$/.test(t) ? t : null;
}

function fenceToken(value) {
  if (typeof value === 'string') {
    const t = value.trim();
    return t === '' ? null : t;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return null;
}

function boolOrNull(value) {
  return typeof value === 'boolean' ? value : null;
}

function nonNegIntOrNull(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

function positiveNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function iso(ms) {
  return new Date(ms).toISOString();
}

// ISO date (UTC midnight) or ISO date-time with an EXPLICIT zone/offset.
// A zone-less date-time is rejected so Date.parse can never depend on the
// machine timezone.
function parseTimeMs(value) {
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.trunc(value) : null;
  }
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (s === '') return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const t = Date.parse(`${s}T00:00:00.000Z`);
    return Number.isFinite(t) ? t : null;
  }
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/.test(s)) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

function slugify(value) {
  let s = String(value).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/-+/g, '-');
  s = s.replace(/^[-.]+/, '').replace(/[-.]+$/, '');
  if (s === '') s = 'task';
  if (s.length > 48) s = s.slice(0, 48).replace(/[-.]+$/, '');
  return s === '' ? 'task' : s;
}

function fnv1a32Hex(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function normalizeClaimPath(value) {
  let s = value.replace(/\\/g, '/');
  while (s.startsWith('./')) s = s.slice(2);
  s = s.replace(/\/{2,}/g, '/');
  if (s.length > 1 && s.endsWith('/')) s = s.replace(/\/+$/, '');
  return s;
}

function hasProcessRef(value) {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return Boolean(value);
}

/* ------------------------------------------------------------------------- */
/* Warnings                                                                   */
/* ------------------------------------------------------------------------- */

const WARNING_FIELDS = ['taskId', 'worktreeId', 'leaseId', 'branch', 'claim', 'detail'];

function warningSortKey(entry) {
  return [entry.code, entry.taskId ?? '', entry.worktreeId ?? '', entry.leaseId ?? '', entry.branch ?? '', entry.claim ?? '', entry.detail ?? ''].join('\u0000');
}

class WarningBag {
  constructor(limit) {
    this.limit = limit;
    this.entries = new Map();
  }

  add(code, fields = {}) {
    const entry = { code };
    for (const key of WARNING_FIELDS) {
      if (fields[key] !== undefined && fields[key] !== null) entry[key] = String(fields[key]);
    }
    const key = warningSortKey(entry);
    if (!this.entries.has(key)) this.entries.set(key, entry);
  }

  build() {
    const sorted = Array.from(this.entries.values()).sort((a, b) => cmpStr(warningSortKey(a), warningSortKey(b)));
    const counts = {};
    for (const w of sorted) counts[w.code] = (counts[w.code] ?? 0) + 1;
    const countsSorted = {};
    for (const key of Object.keys(counts).sort(cmpStr)) countsSorted[key] = counts[key];
    const list = sorted.slice(0, this.limit);
    return {
      warnings: list,
      warningCount: sorted.length,
      warningsTruncated: sorted.length > list.length,
      warningCountsByCode: countsSorted,
    };
  }
}

/* ------------------------------------------------------------------------- */
/* Policy                                                                     */
/* ------------------------------------------------------------------------- */

function normalizePolicy(rawPolicy) {
  const defaults = WORKTREE_OWNERSHIP_DEFAULT_POLICY;
  const raw = isPlainObject(rawPolicy) ? rawPolicy : {};
  let valid = true;

  let cleanupMinAgeMs = defaults.cleanupMinAgeMs;
  if (raw.cleanupMinAgeMs !== undefined) {
    if (typeof raw.cleanupMinAgeMs === 'number' && Number.isFinite(raw.cleanupMinAgeMs) && raw.cleanupMinAgeMs >= 0) {
      cleanupMinAgeMs = Math.trunc(raw.cleanupMinAgeMs);
    } else {
      cleanupMinAgeMs = null;
      valid = false;
    }
  }

  let maxWarnings = defaults.maxWarnings;
  if (raw.maxWarnings !== undefined) {
    if (typeof raw.maxWarnings === 'number' && Number.isInteger(raw.maxWarnings) && raw.maxWarnings >= 1) {
      maxWarnings = Math.min(raw.maxWarnings, 1000);
    } else {
      valid = false;
    }
  }

  let worktreeNamePrefix = defaults.worktreeNamePrefix;
  if (raw.worktreeNamePrefix !== undefined) {
    if (typeof raw.worktreeNamePrefix === 'string' && /^[A-Za-z0-9._-]+$/.test(raw.worktreeNamePrefix)) worktreeNamePrefix = raw.worktreeNamePrefix;
    else valid = false;
  }

  let branchPrefix = defaults.branchPrefix;
  if (raw.branchPrefix !== undefined) {
    if (typeof raw.branchPrefix === 'string' && /^[A-Za-z0-9._\/-]*$/.test(raw.branchPrefix) && !raw.branchPrefix.includes('..')) branchPrefix = raw.branchPrefix;
    else valid = false;
  }

  let protectedBranches = defaults.protectedBranches;
  if (raw.protectedBranches !== undefined) {
    if (Array.isArray(raw.protectedBranches) && raw.protectedBranches.every((b) => typeof b === 'string' && b.trim() !== '')) {
      protectedBranches = Object.freeze(sortUniqueStrings(raw.protectedBranches.map((b) => b.trim())));
    } else {
      valid = false;
    }
  }

  let requireLeaseForActiveTasks = defaults.requireLeaseForActiveTasks;
  if (raw.requireLeaseForActiveTasks !== undefined) {
    if (typeof raw.requireLeaseForActiveTasks === 'boolean') requireLeaseForActiveTasks = raw.requireLeaseForActiveTasks;
    else valid = false;
  }

  return {
    effective: {
      cleanupMinAgeMs,
      maxWarnings,
      worktreeNamePrefix,
      branchPrefix,
      protectedBranches: Array.from(protectedBranches),
      requireLeaseForActiveTasks,
    },
    cleanupPolicyValid: cleanupMinAgeMs !== null,
    valid,
  };
}

/* ------------------------------------------------------------------------- */
/* Normalizers                                                                */
/* ------------------------------------------------------------------------- */

function arrayInput(value, name, warnings) {
  if (value === undefined || value === null) {
    warnings.add('input_missing', { detail: name });
    return [];
  }
  if (!Array.isArray(value)) {
    throw new WorktreeOwnershipPlannerError(`invalid_${name}`, `${name} must be an array when supplied`);
  }
  return value;
}

function assessCleanliness(raw) {
  const dirtyEvidence = raw.dirty === true || raw.isDirty === true || raw.clean === false
    || raw.uncommitted === true || raw.hasUncommittedChanges === true;
  const untrackedTrue = raw.untracked === true || raw.hasUntracked === true
    || positiveNumber(raw.untrackedCount) || positiveNumber(raw.untrackedFiles);
  const ignoredTrue = raw.ignored === true || raw.hasIgnored === true
    || positiveNumber(raw.ignoredCount) || positiveNumber(raw.ignoredFiles);
  if (dirtyEvidence || untrackedTrue || ignoredTrue) return 'dirty';
  const cleanTrue = raw.clean === true || raw.isClean === true || raw.cleanliness === 'clean';
  const untrackedFalse = raw.untracked === false || raw.untrackedCount === 0 || raw.untrackedFiles === 0;
  const ignoredFalse = raw.ignored === false || raw.ignoredCount === 0 || raw.ignoredFiles === 0;
  if (cleanTrue && untrackedFalse && ignoredFalse) return 'clean';
  return 'unknown';
}

function normalizeWorktrees(rawList, warnings) {
  const records = [];
  let invalidCount = 0;
  let globalUncertain = false;

  for (const raw of rawList) {
    if (!isPlainObject(raw)) {
      warnings.add('invalid_worktree_record', { detail: 'not_an_object' });
      invalidCount += 1;
      globalUncertain = true;
      continue;
    }
    const id = str(raw.id ?? raw.worktreeId ?? raw.name);
    if (id === null) {
      warnings.add('invalid_worktree_record', { detail: 'missing_id' });
      invalidCount += 1;
      globalUncertain = true;
      continue;
    }
    const branch = str(raw.branch);
    const path = str(raw.path);
    const baseSha = hexOrNull(raw.baseSha ?? raw.base);
    const headSha = hexOrNull(raw.headSha ?? raw.head);
    const unpushed = nonNegIntOrNull(raw.unpushedCommits ?? raw.unpushed);
    const merged = boolOrNull(raw.mergedIntoMain ?? raw.merged);
    const locked = boolOrNull(raw.locked);
    const lastActivityMs = parseTimeMs(raw.lastActivityAt);

    records.push({
      id,
      repoId: str(raw.repoId),
      deviceId: str(raw.deviceId),
      path,
      name: str(raw.name),
      branch,
      baseSha,
      headSha,
      exists: raw.exists === false || raw.missing === true ? false : true,
      cleanliness: assessCleanliness(raw),
      unpushedCommits: unpushed,
      mergedIntoMain: merged,
      locked,
      lastActivityMs,
      lastActivityRaw: raw.lastActivityAt,
      processActive: hasProcessRef(raw.processRef) || positiveNumber(raw.processCount),
      assignedTaskId: str(raw.assignedTask ?? raw.assignedTaskId ?? raw.taskId),
      assignedAgentId: str(raw.assignedAgent ?? raw.assignedAgentId ?? raw.agentId),
      fencingToken: fenceToken(raw.fencingToken),
      current: raw.current === true || raw.isCurrent === true || raw.isMainCheckout === true,
      leadProtected: raw.lead === true || raw.isLead === true || raw.reservedForLead === true
        || raw.leadOwned === true || raw.ownerRole === 'lead' || raw.role === 'lead',
      protectedFlag: raw.protected === true || raw.keep === true,
      baseDriftFlag: raw.baseDrift === true || raw.baseMatches === false || raw.baseMismatch === true,
      duplicateId: false,
    });
  }

  const counts = new Map();
  for (const rec of records) counts.set(rec.id, (counts.get(rec.id) ?? 0) + 1);
  for (const rec of records) {
    if ((counts.get(rec.id) ?? 0) > 1) {
      rec.duplicateId = true;
      warnings.add('duplicate_worktree_id', { worktreeId: rec.id });
    }
  }

  // Deterministic order for duplicate ids as well: sort by id, then by the
  // normalized record content. byId picks the first (deterministic) record.
  records.sort((a, b) => cmpStr(a.id, b.id) || cmpStr(JSON.stringify(a), JSON.stringify(b)));
  const byId = new Map();
  for (const rec of records) if (!byId.has(rec.id)) byId.set(rec.id, rec);

  return { records, byId, invalidCount, globalUncertain };
}

function normalizeLeases(rawList, nowMs, warnings) {
  const records = [];
  let invalidCount = 0;
  let globalUncertain = false;
  const seen = new Set();

  for (const raw of rawList) {
    if (!isPlainObject(raw)) {
      warnings.add('invalid_lease_record', { detail: 'not_an_object' });
      invalidCount += 1;
      globalUncertain = true;
      continue;
    }
    const leaseId = str(raw.id ?? raw.leaseId);
    if (leaseId === null) {
      warnings.add('invalid_lease_record', { detail: 'missing_id' });
      invalidCount += 1;
      globalUncertain = true;
      continue;
    }
    if (seen.has(leaseId)) {
      warnings.add('duplicate_lease_id', { leaseId });
      invalidCount += 1;
      globalUncertain = true;
      continue;
    }
    seen.add(leaseId);

    const ownerId = str(raw.ownerId);
    const taskId = str(raw.task ?? raw.taskId);
    const worktreeId = str(raw.worktreeId);
    const branch = str(raw.branch);
    const token = fenceToken(raw.fencingToken);
    const expiresAtMs = parseTimeMs(raw.expiresAt);
    const stateRaw = str(raw.state ?? raw.status);
    const state = stateRaw === null ? null : stateRaw.toLowerCase();
    const released = state !== null && RELEASED_LEASE_STATES.has(state);

    let status;
    if (released) status = 'released';
    else if (expiresAtMs === null) status = 'unknown_expiry';
    else if (expiresAtMs <= nowMs) status = 'expired';
    else status = 'active';

    if (status === 'unknown_expiry') warnings.add('lease_expiry_unknown', { leaseId });
    if (ownerId === null) warnings.add('lease_owner_missing', { leaseId });
    if (taskId === null) warnings.add('lease_task_missing', { leaseId });
    if (worktreeId === null && branch === null) warnings.add('lease_scope_missing', { leaseId });

    records.push({
      leaseId,
      ownerId,
      taskId,
      worktreeId,
      branch,
      fencingToken: token,
      expiresAtMs,
      expiresAtRaw: raw.expiresAt,
      state,
      status,
      effectiveActive: status === 'active' || status === 'unknown_expiry',
    });
  }

  records.sort((a, b) => cmpStr(a.leaseId, b.leaseId));
  return { records, invalidCount, globalUncertain };
}

function normalizeAgents(rawList, warnings) {
  const map = new Map();
  const ambiguous = new Set();
  let invalidCount = 0;

  for (const raw of rawList) {
    let rec = null;
    if (typeof raw === 'string') {
      const id = raw.trim();
      if (id !== '') rec = { agentId: id, ownerId: null, deviceId: null, activeState: 'unknown' };
    } else if (isPlainObject(raw)) {
      const id = str(raw.id ?? raw.agentId);
      if (id !== null) {
        const statusRaw = str(raw.status ?? raw.state);
        const status = statusRaw === null ? null : statusRaw.toLowerCase();
        let activeState = 'unknown';
        if (raw.active === false) activeState = 'inactive';
        else if (raw.active === true) activeState = 'active';
        else if (status !== null && ['inactive', 'retired', 'revoked', 'disabled', 'offline'].includes(status)) activeState = 'inactive';
        else if (status !== null && ['active', 'idle', 'online', 'running'].includes(status)) activeState = 'active';
        rec = {
          agentId: id,
          ownerId: str(raw.ownerId),
          deviceId: str(raw.deviceId),
          activeState,
        };
      }
    }
    if (rec === null) {
      warnings.add('invalid_agent_record');
      invalidCount += 1;
      continue;
    }
    if (map.has(rec.agentId)) {
      ambiguous.add(rec.agentId);
      warnings.add('duplicate_agent_id', { detail: rec.agentId });
      continue;
    }
    map.set(rec.agentId, rec);
  }

  return { map, ambiguous, invalidCount };
}

function normalizeBranches(rawList, warnings) {
  const map = new Map();
  const ambiguous = new Set();
  let invalidCount = 0;

  for (const raw of rawList) {
    let rec = null;
    if (typeof raw === 'string') {
      const name = raw.trim();
      if (name !== '') rec = { name, headSha: null, baseSha: null, locked: false, protected: false, ownerId: null, taskId: null, worktreeId: null };
    } else if (isPlainObject(raw)) {
      const name = str(raw.name ?? raw.branch);
      if (name !== null) {
        rec = {
          name,
          headSha: hexOrNull(raw.headSha),
          baseSha: hexOrNull(raw.baseSha),
          locked: raw.locked === true,
          protected: raw.protected === true,
          ownerId: str(raw.ownerId),
          taskId: str(raw.taskId),
          worktreeId: str(raw.worktreeId),
        };
      }
    }
    if (rec === null) {
      warnings.add('invalid_branch_record');
      invalidCount += 1;
      continue;
    }
    if (map.has(rec.name)) {
      ambiguous.add(rec.name);
      warnings.add('duplicate_branch_record', { branch: rec.name });
      continue;
    }
    map.set(rec.name, rec);
  }

  return { map, ambiguous, invalidCount };
}

/* ------------------------------------------------------------------------- */
/* Task normalization                                                         */
/* ------------------------------------------------------------------------- */

function normalizeClaims(raw) {
  const files = raw.files === undefined ? [] : raw.files;
  const rawClaims = raw.claims === undefined ? [] : raw.claims;
  if (!Array.isArray(files) || !Array.isArray(rawClaims)) {
    return { claims: [], valid: false };
  }
  const out = new Set();
  for (const file of files) {
    if (typeof file !== 'string' || file.trim() === '') return { claims: [], valid: false };
    out.add(`file:${normalizeClaimPath(file.trim())}`);
  }
  for (const claim of rawClaims) {
    if (typeof claim !== 'string' || claim.trim() === '') return { claims: [], valid: false };
    const text = claim.trim();
    if (/^file:/i.test(text)) out.add(`file:${normalizeClaimPath(text.slice(5).trim())}`);
    else out.add(text);
  }
  return { claims: Array.from(out).sort(cmpStr), valid: true };
}

function normalizeDependencies(raw) {
  const deps = raw.dependencies === undefined ? [] : raw.dependencies;
  if (!Array.isArray(deps)) return { dependencies: [], valid: false };
  const out = new Set();
  for (const dep of deps) {
    if (typeof dep !== 'string' || dep.trim() === '') return { dependencies: [], valid: false };
    out.add(dep.trim());
  }
  return { dependencies: Array.from(out).sort(cmpStr), valid: true };
}

function validBranchName(name) {
  if (typeof name !== 'string' || name === '') return false;
  if (name.startsWith('-') || name.startsWith('/') || name.endsWith('/') || name.endsWith('.')) return false;
  if (name.includes('..') || name.includes('//') || /\s/.test(name)) return false;
  return /^[A-Za-z0-9._\/-]+$/.test(name);
}

function normalizeTask(raw) {
  const taskId = str(raw.taskId);
  const problems = [];

  const ownerId = str(raw.ownerId);
  const agentId = str(raw.agentId);
  const deviceId = str(raw.deviceId);
  if (ownerId === null) problems.push('owner_missing');
  if (agentId === null) problems.push('agent_missing');
  if (deviceId === null) problems.push('device_missing');

  const statusRaw = str(raw.status);
  const taskStatus = statusRaw === null ? null : statusRaw.toLowerCase();
  let isActive = false;
  let terminal = null;
  let statusKnown = true;
  if (taskStatus !== null && ACTIVE_TASK_STATUSES.has(taskStatus)) isActive = true;
  else if (taskStatus !== null && WAITING_TASK_STATUSES.has(taskStatus)) isActive = false;
  else if (taskStatus !== null && SUCCESS_TERMINAL_STATUSES.has(taskStatus)) terminal = 'success';
  else if (taskStatus !== null && FAILED_TERMINAL_STATUSES.has(taskStatus)) terminal = 'failed';
  else { statusKnown = false; problems.push('unknown_task_status'); }

  let branch = null;
  const rawBranch = raw.branch;
  if (rawBranch !== undefined && rawBranch !== null && rawBranch !== '') {
    if (typeof rawBranch === 'string' && validBranchName(rawBranch.trim())) branch = rawBranch.trim();
    else problems.push('branch_invalid');
  }

  const baseCommit = hexOrNull(raw.baseCommit ?? raw.base);
  if (baseCommit === null) problems.push('base_invalid');

  let worktreeId = null;
  const rawWorktreeId = raw.worktreeId ?? raw.requestedWorktreeId;
  if (rawWorktreeId !== undefined && rawWorktreeId !== null) {
    if (typeof rawWorktreeId === 'string' && rawWorktreeId.trim() !== '') worktreeId = rawWorktreeId.trim();
    else problems.push('worktree_id_invalid');
  }

  let fencingToken = null;
  if (raw.fencingToken !== undefined && raw.fencingToken !== null) {
    fencingToken = fenceToken(raw.fencingToken);
    if (fencingToken === null) problems.push('fencing_token_invalid');
  }

  const claimInfo = normalizeClaims(raw);
  if (!claimInfo.valid) problems.push('claims_malformed');
  const depInfo = normalizeDependencies(raw);
  if (!depInfo.valid) problems.push('dependencies_malformed');

  const repoId = str(raw.repoId);

  return {
    taskId,
    ownerId,
    agentId,
    deviceId,
    taskStatus,
    statusKnown,
    isActive,
    terminal,
    branch,
    branchDerived: false,
    baseCommit,
    claims: claimInfo.claims,
    claimsValid: claimInfo.valid,
    dependencies: depInfo.dependencies,
    dependenciesValid: depInfo.valid,
    requestedWorktreeId: worktreeId,
    fencingToken,
    repoId,
    problems: sortUniqueStrings(problems),
  };
}

/* ------------------------------------------------------------------------- */
/* Branches, dependency graph and name allocation                             */
/* ------------------------------------------------------------------------- */

function assignDerivedBranches(tasks, policy) {
  const explicit = tasks.filter((t) => t.branch !== null);
  const derived = tasks.filter((t) => t.branch === null).sort((a, b) => cmpStr(a.taskId, b.taskId));
  const explicitSet = new Set(explicit.map((t) => t.branch));

  const baseOf = new Map();
  const counts = new Map();
  for (const t of explicit) counts.set(t.branch, (counts.get(t.branch) ?? 0) + 1);
  for (const t of derived) {
    const base = `${policy.branchPrefix}${slugify(t.taskId)}`;
    baseOf.set(t.taskId, base);
    counts.set(base, (counts.get(base) ?? 0) + 1);
  }

  const assigned = new Set(explicit.map((t) => t.branch));
  for (const t of derived) {
    const base = baseOf.get(t.taskId);
    let candidate = base;
    if ((counts.get(base) ?? 0) > 1 || assigned.has(candidate)) {
      candidate = `${base}-${fnv1a32Hex(t.taskId)}`;
      let n = 2;
      while (assigned.has(candidate) || explicitSet.has(candidate)) {
        candidate = `${base}-${fnv1a32Hex(t.taskId)}-${n}`;
        n += 1;
      }
    }
    t.branch = candidate;
    t.branchDerived = true;
    assigned.add(candidate);
  }
}

function computeDependencyPlan(planTasks, allTaskRecords, warnings) {
  const edges = new Map();
  for (const t of planTasks) edges.set(t.taskId, new Set());

  const missingDependencies = [];
  const failedDependencies = [];

  for (const t of planTasks) {
    if (!t.dependenciesValid) continue;
    for (const dep of t.dependencies) {
      const other = allTaskRecords.get(dep);
      if (!other) {
        missingDependencies.push({ taskId: t.taskId, dependencyId: dep });
        warnings.add('dependency_missing', { taskId: t.taskId, detail: dep });
        continue;
      }
      if (other.terminal === 'success') continue;
      if (other.terminal === 'failed') {
        failedDependencies.push({ taskId: t.taskId, dependencyId: dep, status: other.taskStatus });
        warnings.add('dependency_failed', { taskId: t.taskId, detail: dep });
        continue;
      }
      edges.get(t.taskId).add(dep);
    }
  }

  missingDependencies.sort((a, b) => cmpStr(a.taskId, b.taskId) || cmpStr(a.dependencyId, b.dependencyId));
  failedDependencies.sort((a, b) => cmpStr(a.taskId, b.taskId) || cmpStr(a.dependencyId, b.dependencyId));

  const dependents = new Map();
  for (const t of planTasks) dependents.set(t.taskId, []);
  for (const t of planTasks) {
    for (const dep of edges.get(t.taskId)) {
      if (dependents.has(dep)) dependents.get(dep).push(t.taskId);
    }
  }

  const indegree = new Map();
  for (const t of planTasks) indegree.set(t.taskId, edges.get(t.taskId).size);

  let frontier = planTasks.map((t) => t.taskId).filter((id) => indegree.get(id) === 0).sort(cmpStr);
  const layers = [];
  const layerOf = new Map();
  let layerIndex = 0;
  while (frontier.length > 0) {
    layers.push({ layer: layerIndex, taskIds: frontier.slice() });
    for (const id of frontier) layerOf.set(id, layerIndex);
    const nextSet = new Set();
    for (const id of frontier) {
      for (const dependent of dependents.get(id) ?? []) {
        indegree.set(dependent, indegree.get(dependent) - 1);
        if (indegree.get(dependent) === 0) nextSet.add(dependent);
      }
    }
    frontier = Array.from(nextSet).sort(cmpStr);
    layerIndex += 1;
  }

  const cycleTaskIds = planTasks.map((t) => t.taskId).filter((id) => !layerOf.has(id)).sort(cmpStr);
  const cycleSet = new Set(cycleTaskIds);
  if (cycleTaskIds.length > 0) warnings.add('dependency_cycle', { detail: cycleTaskIds.join(',') });

  const missingByTask = new Map();
  for (const m of missingDependencies) {
    if (!missingByTask.has(m.taskId)) missingByTask.set(m.taskId, []);
    missingByTask.get(m.taskId).push(m.dependencyId);
  }
  const failedByTask = new Map();
  for (const f of failedDependencies) {
    if (!failedByTask.has(f.taskId)) failedByTask.set(f.taskId, []);
    failedByTask.get(f.taskId).push(f.dependencyId);
  }

  const stateByTask = new Map();
  for (const t of planTasks) {
    const waitingOn = Array.from(edges.get(t.taskId)).sort(cmpStr);
    if (!t.dependenciesValid) {
      stateByTask.set(t.taskId, { state: 'invalid', waitingOn: [], reasons: ['dependencies_malformed'], layer: null });
      continue;
    }
    const reasons = [];
    if (missingByTask.has(t.taskId)) reasons.push('dependency_missing');
    if (failedByTask.has(t.taskId)) reasons.push('dependency_failed');
    if (cycleSet.has(t.taskId)) reasons.push('dependency_cycle');
    let state = 'ready';
    if (reasons.length > 0) state = 'blocked';
    else if (waitingOn.length > 0) state = 'waiting';
    stateByTask.set(t.taskId, {
      state,
      waitingOn,
      reasons,
      layer: layerOf.has(t.taskId) ? layerOf.get(t.taskId) : null,
    });
  }

  const order = [];
  for (const layer of layers) for (const id of layer.taskIds) order.push(id);

  return {
    layers,
    order,
    cycleTaskIds,
    missingDependencies,
    failedDependencies,
    stateByTask,
    edges,
    layerOf,
  };
}

// Transitive non-terminal dependency ancestors of every plan task. Used only to
// tell a dependency-ordered claim pair from one that needs external serialization.
function computeAncestors(planTasks, edges) {
  const memo = new Map();
  const visiting = new Set();
  const walk = (id) => {
    if (memo.has(id)) return memo.get(id);
    if (visiting.has(id)) return new Set();
    visiting.add(id);
    const out = new Set();
    for (const dep of edges.get(id) ?? []) {
      out.add(dep);
      for (const a of walk(dep)) out.add(a);
    }
    visiting.delete(id);
    memo.set(id, out);
    return out;
  };
  for (const t of planTasks) walk(t.taskId);
  return memo;
}

function allocateWorktreeName(task, usedNames, policy) {
  const base = `${policy.worktreeNamePrefix}-${slugify(task.taskId)}`;
  let candidate = base;
  if (usedNames.has(candidate)) {
    candidate = `${base}-${fnv1a32Hex(task.taskId)}`;
    let n = 2;
    while (usedNames.has(candidate)) {
      candidate = `${base}-${fnv1a32Hex(task.taskId)}-${n}`;
      n += 1;
    }
  }
  usedNames.add(candidate);
  return candidate;
}

function baseNameOfPath(path) {
  if (path === null) return null;
  const cleaned = path.replace(/\/+$/, '');
  const idx = cleaned.lastIndexOf('/');
  const base = idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
  return base === '' ? null : base;
}

function leaseMatchesWorktree(lease, wt) {
  if (lease.worktreeId !== null) return lease.worktreeId === wt.id;
  if (lease.branch !== null && wt.branch !== null && lease.branch === wt.branch) return true;
  if (lease.taskId !== null && wt.assignedTaskId !== null && lease.taskId === wt.assignedTaskId) return true;
  return false;
}

/* ------------------------------------------------------------------------- */
/* Main planner                                                               */
/* ------------------------------------------------------------------------- */

export function planWorktreeOwnership(input) {
  if (!isPlainObject(input)) {
    throw new WorktreeOwnershipPlannerError('invalid_input', 'planWorktreeOwnership expects a plain object');
  }
  const nowMs = parseTimeMs(input.now);
  if (nowMs === null) {
    throw new WorktreeOwnershipPlannerError('invalid_now', 'now is required: Date, epoch ms or ISO timestamp with an explicit zone/offset');
  }
  const policyInfo = normalizePolicy(input.policy);
  const policy = policyInfo.effective;
  const warnings = new WarningBag(policy.maxWarnings);

  const rawTasks = arrayInput(input.tasks, 'tasks', warnings);
  const rawWorktrees = arrayInput(input.worktrees, 'worktrees', warnings);
  const rawLeases = arrayInput(input.leases, 'leases', warnings);
  const rawAgents = arrayInput(input.agents, 'agents', warnings);
  const rawBranches = arrayInput(input.branches, 'branches', warnings);

  const worktreeInfo = normalizeWorktrees(rawWorktrees, warnings);
  const leaseInfo = normalizeLeases(rawLeases, nowMs, warnings);
  const agentInfo = normalizeAgents(rawAgents, warnings);
  const branchInfo = normalizeBranches(rawBranches, warnings);
  const worktrees = worktreeInfo.records;
  const leaseEvals = leaseInfo.records;
  const worktreeById = new Map();
  for (const wt of worktrees) {
    if (!worktreeById.has(wt.id)) worktreeById.set(wt.id, wt);
  }

  const conflicts = new Map();
  const conflictKeyOf = (c) => JSON.stringify([c.code, c.taskIds, c.worktreeIds, c.leaseIds, c.branch, c.scope, c.owners]);
  const addConflict = (code, fields = {}) => {
    const conflict = {
      code,
      taskIds: sortUniqueStrings(fields.taskIds ?? []),
      worktreeIds: sortUniqueStrings(fields.worktreeIds ?? []),
      leaseIds: sortUniqueStrings(fields.leaseIds ?? []),
      branch: fields.branch ?? null,
      scope: fields.scope ?? null,
      owners: sortUniqueStrings(fields.owners ?? []),
    };
    conflicts.set(conflictKeyOf(conflict), conflict);
  };

  // Expired/released lease records are reported as stale ownership conflicts
  // whether or not a task references them. They block only an active task (see
  // applyLeaseChecks); for a planned task they remain advisory plus recovery.
  for (const lease of leaseEvals) {
    if (lease.status !== 'expired' && lease.status !== 'released') continue;
    addConflict(lease.status === 'expired' ? 'lease_expired' : 'lease_released', {
      taskIds: lease.taskId === null ? [] : [lease.taskId],
      worktreeIds: lease.worktreeId === null ? [] : [lease.worktreeId],
      leaseIds: [lease.leaseId],
      branch: lease.branch,
    });
  }

  // A malformed top-level ownership record (no usable identity) makes the
  // ownership graph incomplete: assignment fails closed for every task.
  const ownershipGraphIncomplete = worktreeInfo.globalUncertain || leaseInfo.globalUncertain;

  /* ---------------------------- Task grouping --------------------------- */

  const rawTaskGroups = new Map();
  let invalidTaskRecordCount = 0;
  for (const raw of rawTasks) {
    if (!isPlainObject(raw)) {
      warnings.add('invalid_task_record', { detail: 'not_an_object' });
      invalidTaskRecordCount += 1;
      continue;
    }
    const taskId = str(raw.taskId);
    if (taskId === null) {
      warnings.add('invalid_task_record', { detail: 'missing_task_id' });
      invalidTaskRecordCount += 1;
      continue;
    }
    if (!rawTaskGroups.has(taskId)) rawTaskGroups.set(taskId, []);
    rawTaskGroups.get(taskId).push(raw);
  }

  const allTaskRecords = new Map();
  const planTasks = [];
  const duplicateTaskIds = [];

  for (const [taskId, group] of rawTaskGroups) {
    if (group.length > 1) {
      warnings.add('duplicate_task_id', { taskId });
      addConflict('duplicate_task_id', { taskIds: [taskId] });
      duplicateTaskIds.push(taskId);
      continue;
    }
    const task = normalizeTask(group[0]);
    allTaskRecords.set(taskId, task);
    if (task.terminal === null) planTasks.push(task);
  }
  planTasks.sort((a, b) => cmpStr(a.taskId, b.taskId));
  duplicateTaskIds.sort(cmpStr);

  // Agent validation: an agent that is unknown, inactive or bound to another
  // owner/device cannot prove ownership and blocks the task.
  for (const task of planTasks) {
    if (task.agentId !== null) {
      const agent = agentInfo.map.get(task.agentId);
      if (!agent || agentInfo.ambiguous.has(task.agentId)) {
        task.problems.push('agent_unknown');
        warnings.add('agent_unknown', { taskId: task.taskId, detail: task.agentId });
      } else {
        if (agent.ownerId !== null && task.ownerId !== null && agent.ownerId !== task.ownerId) task.problems.push('agent_owner_mismatch');
        if (agent.deviceId !== null && task.deviceId !== null && agent.deviceId !== task.deviceId) task.problems.push('agent_device_mismatch');
        if (agent.activeState === 'inactive') task.problems.push('agent_inactive');
      }
    }
    task.problems = sortUniqueStrings(task.problems);
  }

  assignDerivedBranches(planTasks, policy);

  const depPlan = computeDependencyPlan(planTasks, allTaskRecords, warnings);

  /* ---------------------- Provisional ownership plan --------------------- */

  const usedNames = new Set();
  for (const wt of worktrees) {
    usedNames.add(wt.id);
    if (wt.name !== null) usedNames.add(wt.name);
    const base = baseNameOfPath(wt.path);
    if (base !== null) usedNames.add(base);
  }

  const protectedBranches = new Set(policy.protectedBranches);
  const worktreeByBranch = new Map();
  for (const wt of worktrees) {
    if (wt.branch === null) continue;
    if (!worktreeByBranch.has(wt.branch)) worktreeByBranch.set(wt.branch, []);
    worktreeByBranch.get(wt.branch).push(wt);
  }

  const branchKnown = (name) => branchInfo.map.has(name) || worktreeByBranch.has(name);

  function checkBranchRecord(task, state) {
    if (protectedBranches.has(task.branch)) state.reasons.add('branch_protected');
    if (branchInfo.ambiguous.has(task.branch)) {
      state.reasons.add('branch_conflict');
      addConflict('branch_conflict', { taskIds: [task.taskId], branch: task.branch });
    }
    const record = branchInfo.map.get(task.branch);
    if (!record) return;
    if (record.protected) state.reasons.add('branch_protected');
    if (record.locked) state.reasons.add('branch_locked');
    if (record.taskId !== null && record.taskId !== task.taskId) {
      state.reasons.add('branch_owned_by_other');
      addConflict('branch_conflict', { taskIds: [task.taskId, record.taskId], branch: task.branch });
    }
    if (record.ownerId !== null && task.ownerId !== null && record.ownerId !== task.ownerId) state.reasons.add('branch_owned_by_other');
    if (record.baseSha !== null && task.baseCommit !== null && record.baseSha !== task.baseCommit) {
      state.reasons.add('base_drift');
      state.baseDrift = true;
      addConflict('base_drift', { taskIds: [task.taskId], branch: task.branch });
    }
  }

  function checkWorktreeCompatibility(task, wt, state) {
    const add = (code) => state.reasons.add(code);
    if (wt.duplicateId) add('worktree_conflict');
    if (wt.exists === false) add('worktree_missing');
    if (wt.current) add('protected_current');
    if (wt.leadProtected) add('protected_lead');
    if (wt.protectedFlag) add('protected_flag');
    if (wt.locked === true) add('worktree_locked');
    if (wt.locked === null) warnings.add('worktree_lock_state_unknown', { worktreeId: wt.id });
    if (wt.deviceId !== null && task.deviceId !== null && wt.deviceId !== task.deviceId) add('worktree_device_mismatch');
    if (wt.repoId !== null && task.repoId !== null && wt.repoId !== task.repoId) add('worktree_repo_mismatch');

    if (wt.assignedTaskId !== null && wt.assignedTaskId !== task.taskId) {
      add('worktree_wrong_owner');
      addConflict('worktree_wrong_owner', {
        taskIds: [task.taskId, wt.assignedTaskId],
        worktreeIds: [wt.id],
        owners: [task.ownerId],
      });
    }
    if (wt.assignedTaskId === task.taskId) {
      if (wt.assignedAgentId === null) add('worktree_agent_unknown');
      else if (wt.assignedAgentId !== task.agentId) {
        add('worktree_wrong_owner');
        addConflict('worktree_wrong_owner', {
          taskIds: [task.taskId],
          worktreeIds: [wt.id],
          owners: [task.ownerId],
        });
      }
    } else if (wt.assignedTaskId === null && wt.assignedAgentId !== null) {
      if (wt.assignedAgentId !== task.agentId) add('worktree_wrong_owner');
      else add('worktree_task_unbound');
    }
  }

  function planReuseInto(task, wt, state) {
    checkWorktreeCompatibility(task, wt, state);
    if (wt.baseDriftFlag) {
      state.reasons.add('base_drift');
      state.baseDrift = true;
      addConflict('base_drift', { taskIds: [task.taskId], worktreeIds: [wt.id] });
    }
    if (wt.baseSha === null) {
      state.reasons.add('base_unknown');
      warnings.add('worktree_base_unknown', { worktreeId: wt.id });
    } else if (task.baseCommit !== null && wt.baseSha !== task.baseCommit) {
      state.reasons.add('base_drift');
      state.baseDrift = true;
      addConflict('base_drift', { taskIds: [task.taskId], worktreeIds: [wt.id] });
    }
    state.action = 'reuse';
    state.worktreeId = wt.id;
    state.candidateWorktreeId = wt.id;
    state.planned = null;
  }

  function planCreateBranchInto(task, wt, state) {
    checkWorktreeCompatibility(task, wt, state);
    if (wt.baseDriftFlag) {
      state.reasons.add('base_drift');
      state.baseDrift = true;
      addConflict('base_drift', { taskIds: [task.taskId], worktreeIds: [wt.id] });
    }
    for (const other of worktreeByBranch.get(task.branch) ?? []) {
      if (other.id !== wt.id) state.reasons.add('branch_checked_out_elsewhere');
    }
    const branchExists = branchKnown(task.branch);
    state.action = 'create_branch';
    state.planned = {
      worktreeId: wt.id,
      worktreeName: wt.name ?? baseNameOfPath(wt.path) ?? wt.id,
      branch: task.branch,
      baseCommit: task.baseCommit,
      createWorktree: false,
      createBranch: !branchExists,
      branchExists,
    };
    state.worktreeId = wt.id;
    state.candidateWorktreeId = wt.id;
  }

  function planCreateWorktreeInto(task, state) {
    for (const other of worktreeByBranch.get(task.branch) ?? []) {
      // A task without a pinned worktree already picked a single match above;
      // reaching here with a worktree on the branch means ambiguity remained.
      void other;
      state.reasons.add('branch_checked_out_elsewhere');
    }
    const branchExists = branchKnown(task.branch);
    const name = allocateWorktreeName(task, usedNames, policy);
    state.action = 'create_worktree';
    state.planned = {
      worktreeId: name,
      worktreeName: name,
      branch: task.branch,
      baseCommit: task.baseCommit,
      createWorktree: true,
      createBranch: !branchExists,
      branchExists,
    };
    state.worktreeId = name;
    state.candidateWorktreeId = name;
  }

  function provisionalPlan(task) {
    const state = {
      reasons: new Set(task.problems),
      chosen: null,
      action: 'none',
      planned: null,
      worktreeId: null,
      existingWorktreeId: null,
      candidateWorktreeId: null,
      baseDrift: false,
      lease: null,
    };

    if (ownershipGraphIncomplete) state.reasons.add('ownership_graph_incomplete');
    if (task.branch === null) return state;

    // Protected/locked/owned branch records and branch-level base drift apply
    // to every path (reuse included), not only to newly created worktrees.
    checkBranchRecord(task, state);

    if (task.requestedWorktreeId !== null) {
      const wt = worktreeById.get(task.requestedWorktreeId);
      if (!wt) {
        state.reasons.add('worktree_unknown');
        warnings.add('worktree_unknown', { taskId: task.taskId, worktreeId: task.requestedWorktreeId });
        return state;
      }
      state.chosen = wt;
      state.existingWorktreeId = wt.id;
      const others = worktrees.filter((w) => w.id !== wt.id && w.branch === task.branch);
      if (others.length > 0) {
        state.reasons.add('worktree_conflict');
        addConflict('worktree_conflict', { taskIds: [task.taskId], worktreeIds: [wt.id, ...others.map((w) => w.id)], branch: task.branch });
      }
      if (wt.branch === task.branch) planReuseInto(task, wt, state);
      else planCreateBranchInto(task, wt, state);
      return state;
    }

    const matches = worktrees.filter((w) => w.branch === task.branch);
    if (matches.length > 1) {
      state.reasons.add('worktree_conflict');
      addConflict('worktree_conflict', { taskIds: [task.taskId], worktreeIds: matches.map((w) => w.id), branch: task.branch });
      return state;
    }
    if (matches.length === 1) {
      const wt = matches[0];
      state.chosen = wt;
      state.existingWorktreeId = wt.id;
      planReuseInto(task, wt, state);
      return state;
    }
    planCreateWorktreeInto(task, state);
    return state;
  }

  const planStates = new Map();
  for (const task of planTasks) planStates.set(task.taskId, provisionalPlan(task));

  /* --------------------------- Conflict groups --------------------------- */

  // duplicate worktree ids are a worktree-level conflict
  const duplicateWorktreeIds = new Set();
  for (const wt of worktrees) if (wt.duplicateId) duplicateWorktreeIds.add(wt.id);
  for (const id of Array.from(duplicateWorktreeIds).sort(cmpStr)) addConflict('duplicate_worktree_id', { worktreeIds: [id] });

  // two or more non-terminal tasks on the same branch
  const byBranch = new Map();
  for (const task of planTasks) {
    if (task.branch === null) continue;
    if (!byBranch.has(task.branch)) byBranch.set(task.branch, []);
    byBranch.get(task.branch).push(task);
  }
  for (const [branch, group] of byBranch) {
    if (group.length < 2) continue;
    const ids = group.map((t) => t.taskId).sort(cmpStr);
    addConflict('branch_conflict', { taskIds: ids, branch });
    for (const task of group) planStates.get(task.taskId).reasons.add('branch_conflict');
  }

  // two or more non-terminal tasks choosing the same worktree (existing id or
  // a deterministic planned name - planned names are allocated to be unique)
  const byWorktree = new Map();
  for (const task of planTasks) {
    const state = planStates.get(task.taskId);
    if (state.candidateWorktreeId === null) continue;
    const key = state.candidateWorktreeId;
    if (!byWorktree.has(key)) byWorktree.set(key, []);
    byWorktree.get(key).push(task);
  }
  for (const [worktreeId, group] of byWorktree) {
    if (group.length < 2) continue;
    const ids = group.map((t) => t.taskId).sort(cmpStr);
    addConflict('worktree_conflict', { taskIds: ids, worktreeIds: [worktreeId] });
    for (const task of group) planStates.get(task.taskId).reasons.add('worktree_conflict');
  }

  /* ------------------------------- Leases -------------------------------- */

  // Duplicate / overlapping active leases are ownership conflicts on their own.
  const leaseScopes = [
    ['worktree', 'worktreeId'],
    ['branch', 'branch'],
    ['task', 'taskId'],
  ];
  for (const [scope, field] of leaseScopes) {
    const groups = new Map();
    for (const lease of leaseEvals) {
      if (!lease.effectiveActive) continue;
      const value = lease[field];
      if (value === null) continue;
      if (!groups.has(value)) groups.set(value, []);
      groups.get(value).push(lease);
    }
    for (const [value, group] of groups) {
      if (group.length < 2) continue;
      const leaseIds = group.map((l) => l.leaseId).sort(cmpStr);
      const taskIds = sortUniqueStrings(group.map((l) => l.taskId).filter((x) => x !== null));
      addConflict('lease_conflict', {
        scope,
        leaseIds,
        taskIds,
        worktreeIds: scope === 'worktree' ? [value] : [],
        branch: scope === 'branch' ? value : null,
      });
      for (const id of taskIds) {
        const state = planStates.get(id);
        if (state) state.reasons.add('lease_conflict');
      }
    }
  }

  function applyLeaseChecks(task, state) {
    const candidateId = state.candidateWorktreeId;
    const sameTask = leaseEvals.filter((l) => l.taskId === task.taskId);
    const activeSame = sameTask.filter((l) => l.effectiveActive);

    if (activeSame.length > 1) {
      state.reasons.add('lease_conflict');
      addConflict('lease_conflict', { scope: 'task', taskIds: [task.taskId], leaseIds: activeSame.map((l) => l.leaseId) });
    }

    let matched = null;
    for (const lease of activeSame) {
      if (lease.ownerId === null) state.reasons.add('lease_owner_missing');
      else if (lease.ownerId !== task.ownerId) {
        state.reasons.add('lease_owner_mismatch');
        addConflict('lease_owner_mismatch', { taskIds: [task.taskId], leaseIds: [lease.leaseId], owners: [task.ownerId, lease.ownerId] });
      }
      if (lease.branch !== null && task.branch !== null && lease.branch !== task.branch) state.reasons.add('lease_branch_mismatch');
      if (lease.worktreeId !== null && candidateId !== null && lease.worktreeId !== candidateId) state.reasons.add('lease_worktree_mismatch');

      if (lease.fencingToken === null) {
        state.reasons.add('fencing_token_missing');
        warnings.add('lease_fencing_token_missing', { leaseId: lease.leaseId });
      } else {
        if (task.fencingToken !== null && String(task.fencingToken) !== String(lease.fencingToken)) {
          state.reasons.add('fencing_token_mismatch');
          addConflict('fencing_token_mismatch', { taskIds: [task.taskId], leaseIds: [lease.leaseId], worktreeIds: candidateId === null ? [] : [candidateId] });
        }
        if (state.chosen !== null && state.chosen.fencingToken !== null && String(state.chosen.fencingToken) !== String(lease.fencingToken)) {
          state.reasons.add('fencing_token_mismatch');
          addConflict('fencing_token_mismatch', { taskIds: [task.taskId], leaseIds: [lease.leaseId], worktreeIds: [state.chosen.id] });
        }
      }
      if (lease.status === 'unknown_expiry') state.reasons.add('lease_expiry_unknown');
      if (matched === null) matched = lease;
    }

    if (task.isActive && activeSame.length === 0) {
      const inactiveSame = sameTask.filter((l) => l.status === 'expired' || l.status === 'released');
      if (inactiveSame.length > 0) {
        for (const lease of inactiveSame) {
          const reason = lease.status === 'released' ? 'lease_released' : 'lease_expired';
          state.reasons.add(reason);
          addConflict(reason, {
            taskIds: [task.taskId],
            worktreeIds: lease.worktreeId === null ? [] : [lease.worktreeId],
            leaseIds: [lease.leaseId],
            branch: lease.branch,
          });
        }
      } else if (policy.requireLeaseForActiveTasks) {
        state.reasons.add('lease_missing');
        warnings.add('active_task_lease_missing', { taskId: task.taskId });
      }
    }

    if (task.fencingToken !== null && state.chosen !== null && state.chosen.fencingToken !== null
      && String(task.fencingToken) !== String(state.chosen.fencingToken)) {
      state.reasons.add('fencing_token_mismatch');
      addConflict('fencing_token_mismatch', { taskIds: [task.taskId], worktreeIds: [state.chosen.id] });
    }

    // Any other active lease whose scope overlaps this task's planned branch or
    // worktree blocks: ownership is not uniquely attributable.
    for (const lease of leaseEvals) {
      if (!lease.effectiveActive) continue;
      if (lease.taskId === task.taskId) continue;
      const overlapsWorktree = lease.worktreeId !== null && candidateId !== null && lease.worktreeId === candidateId;
      const overlapsBranch = lease.branch !== null && task.branch !== null && lease.branch === task.branch;
      if (!overlapsWorktree && !overlapsBranch) continue;
      state.reasons.add('lease_conflict');
      addConflict('lease_conflict', {
        scope: overlapsWorktree ? 'worktree' : 'branch',
        taskIds: lease.taskId === null ? [task.taskId] : [task.taskId, lease.taskId],
        leaseIds: [lease.leaseId],
        worktreeIds: overlapsWorktree ? [lease.worktreeId] : [],
        branch: overlapsBranch ? lease.branch : null,
      });
    }

    if (matched !== null) {
      state.lease = {
        leaseId: matched.leaseId,
        ownerId: matched.ownerId,
        taskId: matched.taskId,
        worktreeId: matched.worktreeId,
        branch: matched.branch,
        fencingToken: matched.fencingToken,
        expiresAt: matched.expiresAtMs === null ? null : iso(matched.expiresAtMs),
        status: matched.status,
      };
    }
  }

  for (const task of planTasks) applyLeaseChecks(task, planStates.get(task.taskId));

  /* ---------------------- Finalize task assignments ----------------------- */

  const assignments = [];
  for (const task of planTasks) {
    const state = planStates.get(task.taskId);
    const dep = depPlan.stateByTask.get(task.taskId) ?? { state: 'unknown', waitingOn: [], reasons: [], layer: null };
    for (const reason of dep.reasons) state.reasons.add(reason);

    const blockedReasons = sortUniqueStrings(Array.from(state.reasons));
    const blocked = blockedReasons.length > 0;
    const status = blocked ? 'blocked' : dep.state === 'waiting' ? 'waiting' : 'assigned';
    const action = blocked ? 'blocked' : state.action;

    assignments.push({
      taskId: task.taskId,
      ownerId: task.ownerId,
      agentId: task.agentId,
      deviceId: task.deviceId,
      taskStatus: task.taskStatus,
      status,
      action,
      worktreeId: blocked ? null : state.worktreeId,
      branch: task.branch,
      baseCommit: task.baseCommit,
      existingWorktreeId: state.existingWorktreeId,
      candidateWorktreeId: state.candidateWorktreeId,
      planned: blocked ? null : state.planned,
      base: {
        taskBaseCommit: task.baseCommit,
        worktreeBaseSha: state.chosen === null ? null : state.chosen.baseSha,
        drift: state.baseDrift,
      },
      blockedReasons,
      dependencies: task.dependencies.slice(),
      dependencyState: dep.state,
      waitingOn: dep.waitingOn.slice(),
      startableNow: !blocked && dep.state === 'ready',
      claims: task.claims.slice(),
      lease: state.lease,
    });
  }
  // Duplicate task ids are ambiguous ownership records: emit one blocked
  // assignment per duplicated id (never pick one record as the winner).
  for (const taskId of duplicateTaskIds) {
    assignments.push({
      taskId,
      ownerId: null,
      agentId: null,
      deviceId: null,
      taskStatus: null,
      status: 'blocked',
      action: 'blocked',
      worktreeId: null,
      branch: null,
      baseCommit: null,
      existingWorktreeId: null,
      candidateWorktreeId: null,
      planned: null,
      base: { taskBaseCommit: null, worktreeBaseSha: null, drift: false },
      blockedReasons: ['duplicate_task_id'],
      dependencies: [],
      dependencyState: 'invalid',
      waitingOn: [],
      startableNow: false,
      claims: [],
      lease: null,
    });
  }
  assignments.sort((a, b) => cmpStr(a.taskId, b.taskId));

  const assignmentByTask = new Map();
  for (const a of assignments) assignmentByTask.set(a.taskId, a);
  const plannedWorktrees = assignments
    .filter((a) => a.status !== 'blocked' && a.planned !== null)
    .map((a) => ({
      taskId: a.taskId,
      worktreeId: a.planned.worktreeId,
      worktreeName: a.planned.worktreeName,
      branch: a.planned.branch,
      baseCommit: a.planned.baseCommit,
      createWorktree: a.planned.createWorktree,
      createBranch: a.planned.createBranch,
      branchExists: a.planned.branchExists,
    }))
    .sort((a, b) => cmpStr(a.taskId, b.taskId));

  /* ------------------- Serialization and parallel groups ------------------ */

  const ancestors = computeAncestors(planTasks, depPlan.edges);
  const claimGroups = new Map();
  for (const a of assignments) {
    if (a.status === 'blocked') continue;
    for (const claim of a.claims) {
      if (!claimGroups.has(claim)) claimGroups.set(claim, []);
      claimGroups.get(claim).push(a.taskId);
    }
  }

  const claimGroupReports = [];
  const mustSerializePairKeys = new Set();
  const mustSerializePairs = [];
  const dependencyOrderedPairs = [];

  for (const claim of Array.from(claimGroups.keys()).sort(cmpStr)) {
    const ids = sortUniqueStrings(claimGroups.get(claim));
    if (ids.length < 2) continue;
    const pairs = [];
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const a = ids[i];
        const b = ids[j];
        let relation = 'must_serialize';
        let preferredOrder = null;
        if (ancestors.get(a)?.has(b)) {
          relation = 'dependency_ordered';
          preferredOrder = [b, a];
        } else if (ancestors.get(b)?.has(a)) {
          relation = 'dependency_ordered';
          preferredOrder = [a, b];
        }
        if (relation === 'must_serialize') {
          const key = `${a}\u0000${b}`;
          if (!mustSerializePairKeys.has(key)) {
            mustSerializePairKeys.add(key);
            mustSerializePairs.push([a, b]);
          }
        } else {
          dependencyOrderedPairs.push({ taskIds: [a, b], preferredOrder });
        }
        pairs.push({ taskIds: [a, b], relation, preferredOrder });
      }
    }
    claimGroupReports.push({
      claim,
      taskIds: ids,
      pairs,
    });
  }

  mustSerializePairs.sort((a, b) => cmpStr(a[0], b[0]) || cmpStr(a[1], b[1]));
  dependencyOrderedPairs.sort((a, b) => cmpStr(a.taskIds[0], b.taskIds[0]) || cmpStr(a.taskIds[1], b.taskIds[1]));

  // Parallel waves: group unblocked tasks by dependency layer, then greedily
  // partition each layer into claim-disjoint groups. No shared claim is ever
  // put into one group, and blocked tasks never appear in a group.
  const parallelGroups = [];
  for (const layer of depPlan.layers) {
    const candidates = layer.taskIds.filter((id) => assignmentByTask.get(id)?.status !== 'blocked');
    const buckets = [];
    for (const id of candidates.slice().sort(cmpStr)) {
      const a = assignmentByTask.get(id);
      const claims = new Set(a.claims);
      let placed = false;
      for (const bucket of buckets) {
        let overlaps = false;
        for (const claim of claims) {
          if (bucket.claimSet.has(claim)) { overlaps = true; break; }
        }
        if (!overlaps) {
          bucket.taskIds.push(id);
          for (const claim of claims) bucket.claimSet.add(claim);
          placed = true;
          break;
        }
      }
      if (!placed) buckets.push({ taskIds: [id], claimSet: new Set(claims) });
    }
    for (const bucket of buckets) {
      parallelGroups.push({ layer: layer.layer, taskIds: bucket.taskIds.slice().sort(cmpStr) });
    }
  }
  parallelGroups.sort((a, b) => cmpNum(a.layer, b.layer) || cmpStr(a.taskIds[0] ?? '', b.taskIds[0] ?? ''));

  const parallelSafePairKeys = new Set();
  const parallelSafePairs = [];
  for (const group of parallelGroups) {
    for (let i = 0; i < group.taskIds.length; i += 1) {
      for (let j = i + 1; j < group.taskIds.length; j += 1) {
        const a = group.taskIds[i];
        const b = group.taskIds[j];
        const key = `${a}\u0000${b}`;
        if (!parallelSafePairKeys.has(key)) {
          parallelSafePairKeys.add(key);
          parallelSafePairs.push([a, b]);
        }
      }
    }
  }
  parallelSafePairs.sort((a, b) => cmpStr(a[0], b[0]) || cmpStr(a[1], b[1]));

  let maxGroupSize = 0;
  for (const group of parallelGroups) maxGroupSize = Math.max(maxGroupSize, group.taskIds.length);

  /* ------------------------------- Cleanup -------------------------------- */

  const cleanupMinAgeMs = policy.cleanupMinAgeMs;
  const cleanupCandidates = [];
  const cleanupEligible = [];
  // Unknown or ambiguous ownership evidence also disables cleanup: a malformed
  // worktree/lease record, a duplicate task id, a skipped malformed task record
  // or a duplicated worktree id could hide a live claim.
  const cleanupGraphIncomplete = ownershipGraphIncomplete || duplicateTaskIds.length > 0
    || invalidTaskRecordCount > 0 || worktrees.some((w) => w.duplicateId);

  for (const wt of worktrees.slice().sort((a, b) => cmpStr(a.id, b.id))) {
    const reasons = new Set();
    if (cleanupGraphIncomplete || wt.duplicateId) reasons.add('ownership_graph_incomplete');
    if (wt.branch === null) reasons.add('branch_unknown');
    if (wt.exists === false) reasons.add('worktree_missing');
    if (wt.current) reasons.add('protected_current');
    if (wt.leadProtected) reasons.add('protected_lead');
    if (wt.protectedFlag) reasons.add('protected_flag');
    if (wt.locked === true) reasons.add('worktree_locked');
    else if (wt.locked === null) reasons.add('lock_state_unknown');
    if (wt.processActive) reasons.add('process_active');
    if (wt.cleanliness === 'dirty') reasons.add('worktree_not_clean');
    else if (wt.cleanliness !== 'clean') reasons.add('worktree_cleanliness_unknown');
    if (wt.unpushedCommits === null) reasons.add('unpushed_unknown');
    else if (wt.unpushedCommits > 0) reasons.add('unpushed_commits');
    if (wt.mergedIntoMain === null) reasons.add('merge_state_unknown');
    else if (wt.mergedIntoMain === false) reasons.add('not_merged_into_main');

    let ageMs = null;
    if (wt.lastActivityMs === null) reasons.add('activity_unknown');
    else {
      ageMs = nowMs - wt.lastActivityMs;
      if (ageMs < 0) reasons.add('activity_in_future');
      else if (cleanupMinAgeMs !== null && ageMs < cleanupMinAgeMs) reasons.add('too_recent');
    }
    if (cleanupMinAgeMs === null) reasons.add('cleanup_policy_invalid');

    if (wt.assignedTaskId !== null) {
      const assigned = allTaskRecords.get(wt.assignedTaskId);
      if (!assigned) reasons.add('assigned_task_unknown');
      else if (assigned.terminal === null) reasons.add('active_task_assigned');
      else warnings.add('stale_task_assignment', { worktreeId: wt.id, taskId: wt.assignedTaskId });
    }

    if (wt.assignedAgentId !== null) {
      const agent = agentInfo.map.get(wt.assignedAgentId);
      if (!agent || agentInfo.ambiguous.has(wt.assignedAgentId)) reasons.add('assigned_agent_unknown');
      else if (agent.activeState !== 'inactive') reasons.add('assigned_agent_active');
    }

    const staleLeaseIds = [];
    for (const lease of leaseEvals) {
      if (!leaseMatchesWorktree(lease, wt)) continue;
      if (lease.effectiveActive) {
        reasons.add(lease.status === 'unknown_expiry' ? 'lease_expiry_unknown' : 'active_lease');
      } else if (lease.status === 'expired' || lease.status === 'released') {
        staleLeaseIds.push(lease.leaseId);
      }
    }
    staleLeaseIds.sort(cmpStr);

    const activeTaskClaimIds = [];
    for (const task of planTasks) {
      const a = assignmentByTask.get(task.taskId);
      const claimsThisWorktree = (task.branch !== null && wt.branch !== null && task.branch === wt.branch)
        || task.requestedWorktreeId === wt.id
        || (a !== undefined && a.candidateWorktreeId === wt.id);
      if (claimsThisWorktree) activeTaskClaimIds.push(task.taskId);
    }
    activeTaskClaimIds.sort(cmpStr);
    if (activeTaskClaimIds.length > 0) reasons.add('active_task_claim');

    const sortedReasons = Array.from(reasons).sort(cmpStr);
    const eligible = sortedReasons.length === 0;
    const candidate = {
      worktreeId: wt.id,
      repoId: wt.repoId,
      path: wt.path,
      branch: wt.branch,
      eligible,
      reasons: sortedReasons,
      ageMs,
      staleLeaseIds,
      activeTaskClaimIds,
      facts: {
        cleanliness: wt.cleanliness,
        locked: wt.locked,
        processActive: wt.processActive,
        unpushedCommits: wt.unpushedCommits,
        mergedIntoMain: wt.mergedIntoMain,
        current: wt.current,
        leadProtected: wt.leadProtected,
        protectedFlag: wt.protectedFlag,
        assignedTaskId: wt.assignedTaskId,
        assignedAgentId: wt.assignedAgentId,
      },
    };
    cleanupCandidates.push(candidate);
    if (eligible) cleanupEligible.push(wt.id);
  }
  cleanupEligible.sort(cmpStr);

  /* ------------------------------ Recovery -------------------------------- */

  const suggestionMap = new Map();
  const addSuggestion = (suggestion, fields = {}) => {
    const entry = { suggestion, readOnly: true, automatic: false };
    for (const key of ['taskId', 'leaseId', 'worktreeId', 'branch', 'reason']) {
      if (fields[key] !== undefined && fields[key] !== null) entry[key] = String(fields[key]);
    }
    const key = JSON.stringify([entry.suggestion, entry.taskId ?? '', entry.leaseId ?? '', entry.worktreeId ?? '', entry.branch ?? '', entry.reason ?? '']);
    if (!suggestionMap.has(key)) suggestionMap.set(key, entry);
  };

  for (const lease of leaseEvals) {
    if (lease.status === 'expired') {
      addSuggestion('reclaim_expired_lease', {
        leaseId: lease.leaseId,
        taskId: lease.taskId,
        worktreeId: lease.worktreeId,
        branch: lease.branch,
        reason: 'lease_expired',
      });
    }
    if (lease.effectiveActive) {
      const leaseTask = lease.taskId === null ? null : allTaskRecords.get(lease.taskId);
      if (lease.taskId === null || !leaseTask || leaseTask.terminal !== null) {
        addSuggestion('reclaim_stale_lease', {
          leaseId: lease.leaseId,
          taskId: lease.taskId,
          worktreeId: lease.worktreeId,
          branch: lease.branch,
          reason: lease.taskId === null ? 'lease_task_missing' : 'lease_task_terminal',
        });
      }
    }
  }

  for (const a of assignments) {
    if (a.blockedReasons.includes('lease_expired') || a.blockedReasons.includes('lease_released')) {
      addSuggestion('renew_or_reclaim_expired_lease', {
        taskId: a.taskId,
        leaseId: a.lease ? a.lease.leaseId : undefined,
        worktreeId: a.candidateWorktreeId,
        branch: a.branch,
        reason: 'active_task_lease_inactive',
      });
    }
    if (a.blockedReasons.includes('lease_missing')) {
      addSuggestion('attach_active_lease', { taskId: a.taskId, worktreeId: a.candidateWorktreeId, branch: a.branch, reason: 'lease_missing' });
    }
    if (a.blockedReasons.includes('base_drift')) {
      addSuggestion('resolve_base_drift', { taskId: a.taskId, worktreeId: a.candidateWorktreeId, branch: a.branch, reason: 'base_drift' });
    }
  }

  const recoverySuggestions = Array.from(suggestionMap.values()).sort((a, b) => {
    return cmpStr(a.suggestion, b.suggestion)
      || cmpStr(a.taskId ?? '', b.taskId ?? '')
      || cmpStr(a.leaseId ?? '', b.leaseId ?? '')
      || cmpStr(a.worktreeId ?? '', b.worktreeId ?? '')
      || cmpStr(a.branch ?? '', b.branch ?? '');
  });

  /* --------------------------- Worktree report ---------------------------- */

  const worktreeAssessments = worktrees.slice().sort((a, b) => cmpStr(a.id, b.id)).map((wt) => ({
    worktreeId: wt.id,
    repoId: wt.repoId,
    deviceId: wt.deviceId,
    path: wt.path,
    branch: wt.branch,
    cleanliness: wt.cleanliness,
    locked: wt.locked,
    processActive: wt.processActive,
    unpushedCommits: wt.unpushedCommits,
    mergedIntoMain: wt.mergedIntoMain,
    current: wt.current,
    leadProtected: wt.leadProtected,
    protectedFlag: wt.protectedFlag,
    assignedTaskId: wt.assignedTaskId,
    assignedAgentId: wt.assignedAgentId,
    fencingToken: wt.fencingToken,
    duplicateId: wt.duplicateId,
    baseSha: wt.baseSha,
    headSha: wt.headSha,
  }));

  /* ------------------------------- Summary -------------------------------- */

  const warningsReport = warnings.build();

  const allConflicts = Array.from(conflicts.values()).sort((a, b) => {
    return cmpStr(a.code, b.code)
      || cmpStr(a.taskIds.join(','), b.taskIds.join(','))
      || cmpStr(a.worktreeIds.join(','), b.worktreeIds.join(','))
      || cmpStr(a.leaseIds.join(','), b.leaseIds.join(','))
      || cmpStr(a.branch ?? '', b.branch ?? '')
      || cmpStr(a.scope ?? '', b.scope ?? '')
      || cmpStr(a.owners.join(','), b.owners.join(','));
  });

  const leaseReports = leaseEvals.map((lease) => ({
    leaseId: lease.leaseId,
    ownerId: lease.ownerId,
    taskId: lease.taskId,
    worktreeId: lease.worktreeId,
    branch: lease.branch,
    fencingToken: lease.fencingToken,
    expiresAt: lease.expiresAtMs === null ? null : iso(lease.expiresAtMs),
    state: lease.state,
    status: lease.status,
  }));

  let terminalTaskCount = 0;
  for (const t of allTaskRecords.values()) if (t.terminal !== null) terminalTaskCount += 1;

  const summary = {
    taskCount: rawTasks.length,
    validTaskCount: allTaskRecords.size,
    planTaskCount: planTasks.length,
    terminalTaskCount,
    duplicateTaskIdCount: Array.from(rawTaskGroups.values()).filter((g) => g.length > 1).length,
    invalidTaskRecordCount,
    assignedCount: assignments.filter((a) => a.status === 'assigned').length,
    waitingCount: assignments.filter((a) => a.status === 'waiting').length,
    blockedCount: assignments.filter((a) => a.status === 'blocked').length,
    reuseCount: assignments.filter((a) => a.action === 'reuse').length,
    createWorktreeCount: assignments.filter((a) => a.action === 'create_worktree').length,
    createBranchCount: assignments.filter((a) => a.action === 'create_branch').length,
    startableNowCount: assignments.filter((a) => a.startableNow).length,
    worktreeCount: worktrees.length,
    leaseCount: leaseEvals.length,
    activeLeaseCount: leaseEvals.filter((l) => l.effectiveActive).length,
    expiredLeaseCount: leaseEvals.filter((l) => l.status === 'expired').length,
    conflictCount: allConflicts.length,
    warningCount: warningsReport.warningCount,
    cleanupCandidateCount: cleanupCandidates.length,
    cleanupEligibleCount: cleanupEligible.length,
    serializedClaimGroupCount: claimGroupReports.length,
    mustSerializePairCount: mustSerializePairs.length,
    dependencyOrderedPairCount: dependencyOrderedPairs.length,
    parallelGroupCount: parallelGroups.length,
    parallelSafePairCount: parallelSafePairs.length,
    dependencyLayerCount: depPlan.layers.length,
    dependencyCycleCount: depPlan.cycleTaskIds.length,
    recoverySuggestionCount: recoverySuggestions.length,
    ownershipGraphIncomplete: ownershipGraphIncomplete,
  };

  const report = {
    schema: WORKTREE_OWNERSHIP_PLAN_SCHEMA,
    version: WORKTREE_OWNERSHIP_PLAN_VERSION,
    policyVersion: WORKTREE_OWNERSHIP_POLICY_VERSION,
    generatedAt: iso(nowMs),
    nowMs,
    sideEffects: false,
    deletesAnything: false,
    autoMerge: false,
    policy,
    policyValid: policyInfo.valid,
    summary,
    assignments,
    plannedWorktrees,
    worktrees: worktreeAssessments,
    leases: leaseReports,
    conflicts: allConflicts,
    dependencyOrder: {
      layers: depPlan.layers,
      order: depPlan.order,
      cycleTaskIds: depPlan.cycleTaskIds,
      missingDependencies: depPlan.missingDependencies,
      failedDependencies: depPlan.failedDependencies,
    },
    serialization: {
      claimGroups: claimGroupReports,
      mustSerializePairs,
      dependencyOrderedPairs,
    },
    parallelism: {
      groups: parallelGroups,
      parallelSafePairs,
      mustNotRunInParallelPairs: mustSerializePairs,
      maxGroupSize,
    },
    cleanup: {
      cleanupMinAgeMs,
      evaluatedAt: iso(nowMs),
      performed: false,
      eligible: cleanupEligible,
      candidates: cleanupCandidates,
    },
    recovery: {
      readOnly: true,
      automatic: false,
      suggestions: recoverySuggestions,
    },
    warnings: warningsReport.warnings,
    warningCount: warningsReport.warningCount,
    warningsTruncated: warningsReport.warningsTruncated,
    warningCountsByCode: warningsReport.warningCountsByCode,
    notes: [
      'Pure deterministic planner: zero imports, no clock, randomness, timers, filesystem or network; now is injected.',
      'sideEffects is false: no worktree, branch, lease, task or file is created, modified, deleted, pruned or merged; cleanup is advisory only.',
      'Claims are compared exactly after documented normalization only; no glob, directory, branch-name or history inference is performed.',
      'Unknown or malformed ownership evidence fails closed (blocked assignment or cleanup ineligible); conflicts reflect only supplied records.',
      'No conflict history is invented and no automatic merge is proposed.',
    ],
  };

  return deepFreeze(report);
}

export default planWorktreeOwnership;
