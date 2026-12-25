// V7 D1 follow-up — read-only morning-report + notification-plan projection.
//
// Pure deterministic module: no filesystem, network, timers, environment,
// child-process, randomness or database access. It consumes the same injected
// snapshot the Mission Control / morning-report pure builders use, derives
// notification candidates from the snapshot's already-authorized goal events
// and calls `buildMorningReport` + `buildNotificationPlan` with the supplied
// viewer allow-list / authorize hook. Nothing is sent and no state is written.
//
// Bounds:
//   * `limit` caps every returned list (default 20, max 50);
//   * at most 200 in-window source events are evaluated (newest 200);
//   * the report / notification window is capped at 7 days.
//
// `options.now` is REQUIRED: this module never reads the wall clock.
import { createHash } from 'node:crypto';
import {
  buildMorningReport,
  buildNotificationPlan,
  missionControlStableStringify,
  MissionControlError,
  MISSION_CONTROL_DEFAULTS,
} from './missionControl.js';

export const MISSION_CONTROL_NOTIFICATION_PLAN_PROJECTION_SCHEMA =
  'shall.missionControl.notificationPlanProjection.v1';

export const MISSION_CONTROL_NOTIFICATION_PLAN_LIMITS = Object.freeze({
  defaultLimit: 20,
  maxLimit: 50,
  maxCandidateEvents: 200,
  defaultWindowMs: MISSION_CONTROL_DEFAULTS.reportWindowMs,
  maxWindowMs: 7 * 24 * 60 * 60 * 1000,
  maxDedupeWindowMs: 24 * 60 * 60 * 1000,
});

export const MISSION_CONTROL_NOTIFICATION_PLAN_LIMITATIONS = Object.freeze([
  'Read-only projection only: it never sends a notification or email and never persists notification state; proposedState is a preview, not a write.',
  'Notification candidates are derived only from the authorized goal events inside the morning-report window; no other source is consulted and no prior notification state is read.',
  'All returned lists are capped by limit; total counts are reported separately. Source events beyond the candidate cap are counted but not evaluated.',
  'The report / notification window is capped at 7 days. The caller must inject now; this module never reads the wall clock.',
  'Strings come from the pure Mission Control builders, which whitelist fields and deep-redact secret, email, phone, identifier, financial and patient-shaped values.',
  'This endpoint is a GET preview only: there is no send, delivery, quiet-hours preference persistence or notification state mutation.',
]);

const isPlain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function fail(code, message) {
  throw new MissionControlError(code, message);
}

function timeMs(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Date.parse(value);
  return NaN;
}

function clipText(value, max) {
  if (typeof value !== 'string') return '';
  return value.length > max ? value.slice(0, max) : value;
}

function compareDescending(a, b) {
  const at = b.atMs - a.atMs;
  if (at !== 0) return at;
  return a.candidate.id < b.candidate.id ? 1 : a.candidate.id > b.candidate.id ? -1 : 0;
}

function deriveCandidates(events, sinceMs, untilMs) {
  const entries = [];
  for (const event of events) {
    if (!isPlain(event)) continue;
    if (typeof event.id !== 'string' || !event.id.trim()) continue;
    if (typeof event.goalId !== 'string' || !event.goalId.trim()) continue;
    const atMs = timeMs(event.at);
    if (!Number.isFinite(atMs) || atMs < sinceMs || atMs > untilMs) continue;
    const rawKind = typeof event.kind === 'string' ? event.kind
      : (typeof event.type === 'string' ? event.type : '');
    const normalized = rawKind.trim().toLowerCase().replace(/[\s-]+/g, '_');
    const type = /^[a-z][a-z0-9_]{0,63}$/.test(normalized) ? normalized : 'activity';
    const stepId = typeof event.stepId === 'string' && event.stepId.trim()
      ? event.stepId.trim() : null;
    const title = clipText(event.title, 500);
    const body = clipText(event.summary, 4000);
    entries.push({
      atMs,
      candidate: {
        id: event.id.trim(),
        type,
        urgency: 'normal',
        at: new Date(atMs).toISOString(),
        goalId: event.goalId.trim(),
        stepId,
        ...(title.trim() ? { title } : {}),
        ...(body.trim() ? { body } : {}),
      },
    });
  }
  entries.sort(compareDescending);
  return entries;
}

function truncationForPlan(plan, limit) {
  return {
    notifications: plan.notifications.length > limit,
    suppressed: plan.suppressed.length > limit,
    deferred: plan.deferred.length > limit,
    digestItems: plan.digest.items.length > limit,
    proposedStateSeen: plan.state.seen.length > limit,
  };
}

function truncationForReport(report, limit) {
  return {
    finished: report.finished.length > limit,
    evidence: report.evidence.length > limit,
    changed: report.changed.length > limit,
    failed: report.failed.length > limit,
    skipped: report.skipped.length > limit,
    inFlight: report.inFlight.length > limit,
  };
}

function anyTrue(object) {
  return Object.values(object).some((value) => value === true);
}

/**
 * Build the bounded, read-only projection of the morning report and the
 * notification plan over one snapshot.
 *
 * Required: `options.now`, `options.viewer`. The existing pure builders also
 * require either a viewer allow-list or an `authorize(request)` callback.
 * Optional: timezone, since, until, windowMs, limit, quietHours, dedupeWindowMs.
 */
export function buildMissionControlNotificationPlanProjection(snapshot, options = {}) {
  if (!isPlain(options)) fail('missionControlNotificationPlan/invalid-input', 'options must be an object');
  if (options.now === undefined || options.now === null) {
    fail('missionControlNotificationPlan/missing-now', 'now must be injected explicitly');
  }
  const nowMs = timeMs(options.now);
  if (!Number.isFinite(nowMs)) {
    fail('missionControlNotificationPlan/invalid-input', 'now must be a valid date/time');
  }

  const limits = MISSION_CONTROL_NOTIFICATION_PLAN_LIMITS;
  const limit = options.limit === undefined ? limits.defaultLimit : options.limit;
  if (!Number.isInteger(limit) || limit < 1 || limit > limits.maxLimit) {
    fail(
      'missionControlNotificationPlan/invalid-limit',
      `limit must be an integer from 1 to ${limits.maxLimit}`,
    );
  }

  const dedupeWindowMs = options.dedupeWindowMs;
  if (dedupeWindowMs !== undefined && (
    !Number.isInteger(dedupeWindowMs)
    || dedupeWindowMs < 0
    || dedupeWindowMs > limits.maxDedupeWindowMs
  )) {
    fail(
      'missionControlNotificationPlan/invalid-dedupe-window',
      `dedupeWindowMs must be an integer from 0 to ${limits.maxDedupeWindowMs}`,
    );
  }

  const hasSince = options.since !== undefined && options.since !== null;
  const hasUntil = options.until !== undefined && options.until !== null;
  if (options.windowMs !== undefined && (hasSince || hasUntil)) {
    fail(
      'missionControlNotificationPlan/invalid-window',
      'windowMs cannot be combined with since or until',
    );
  }
  let windowMs = options.windowMs;
  if (windowMs !== undefined) {
    if (!Number.isInteger(windowMs) || windowMs < 0 || windowMs > limits.maxWindowMs) {
      fail(
        'missionControlNotificationPlan/invalid-window',
        `windowMs must be an integer from 0 to ${limits.maxWindowMs}`,
      );
    }
  } else if (!hasSince && !hasUntil) {
    windowMs = limits.defaultWindowMs;
  }

  const untilMs = hasUntil ? timeMs(options.until) : nowMs;
  if (!Number.isFinite(untilMs)) {
    fail('missionControlNotificationPlan/invalid-window', 'until must be a valid date/time');
  }
  const sinceMs = hasSince
    ? timeMs(options.since)
    : untilMs - (windowMs === undefined ? limits.defaultWindowMs : windowMs);
  if (!Number.isFinite(sinceMs)) {
    fail('missionControlNotificationPlan/invalid-window', 'since must be a valid date/time');
  }
  if (sinceMs > untilMs) {
    fail('missionControlNotificationPlan/invalid-window', 'since must not be after until');
  }
  if (untilMs - sinceMs > limits.maxWindowMs) {
    fail(
      'missionControlNotificationPlan/invalid-window',
      `the report window must not exceed ${limits.maxWindowMs} ms`,
    );
  }

  const reportOptions = {
    now: options.now,
    viewer: options.viewer,
    since: new Date(sinceMs).toISOString(),
    until: new Date(untilMs).toISOString(),
  };
  if (options.timezone !== undefined) reportOptions.timezone = options.timezone;
  if (options.authorize !== undefined) reportOptions.authorize = options.authorize;
  const report = buildMorningReport(snapshot, reportOptions);

  const events = Array.isArray(snapshot?.events) ? snapshot.events : [];
  const entries = deriveCandidates(events, sinceMs, untilMs);
  const sourceEventsInWindow = entries.length;
  const selectedEntries = entries.slice(0, limits.maxCandidateEvents);
  const candidates = selectedEntries.map((entry) => entry.candidate);

  const planOptions = {
    now: options.now,
    viewer: options.viewer,
    state: { seen: [] },
  };
  if (options.timezone !== undefined) planOptions.timezone = options.timezone;
  if (options.authorize !== undefined) planOptions.authorize = options.authorize;
  if (options.quietHours !== undefined) planOptions.quietHours = options.quietHours;
  if (dedupeWindowMs !== undefined) planOptions.dedupeWindowMs = dedupeWindowMs;
  const plan = buildNotificationPlan({ ...snapshot, notificationEvents: candidates }, planOptions);

  const morningTruncated = truncationForReport(report, limit);
  const planTruncated = truncationForPlan(plan, limit);
  const sourceEventsTruncated = sourceEventsInWindow > limits.maxCandidateEvents;
  const truncated = sourceEventsTruncated || anyTrue(morningTruncated) || anyTrue(planTruncated);
  const candidatesEvaluated = plan.notifications.length + plan.suppressed.length;

  const redactionKinds = new Set([
    ...(report.redaction?.kinds ?? []),
    ...(plan.redaction?.kinds ?? []),
  ]);
  const redaction = {
    redacted: Boolean(report.redaction?.redacted || plan.redaction?.redacted),
    count: (report.redaction?.count ?? 0) + (plan.redaction?.count ?? 0),
    kinds: [...redactionKinds].sort(),
  };

  const id = `mcnp-${createHash('sha256').update(missionControlStableStringify({
    viewerId: report.viewerId,
    generatedAt: report.generatedAt,
    window: report.window,
    limit,
    morningReportId: report.id,
    notificationPlanId: plan.id,
    truncated,
  })).digest('hex').slice(0, 20)}`;

  return {
    schema: MISSION_CONTROL_NOTIFICATION_PLAN_PROJECTION_SCHEMA,
    id,
    generatedAt: report.generatedAt,
    timezone: report.timezone,
    viewerId: report.viewerId,
    window: { since: report.window.since, until: report.window.until },
    readOnly: true,
    actionsAvailable: false,
    morningReport: {
      schema: report.schema,
      id: report.id,
      generatedAt: report.generatedAt,
      timezone: report.timezone,
      viewerId: report.viewerId,
      window: { since: report.window.since, until: report.window.until },
      counts: { ...report.counts },
      summary: report.summary,
      cost: report.cost,
      ownerDecisions: {
        total: report.ownerDecisions.total,
        expiredCount: report.ownerDecisions.expiredCount,
        counts: { ...report.ownerDecisions.counts },
      },
      finished: report.finished.slice(0, limit),
      evidence: report.evidence.slice(0, limit),
      changed: report.changed.slice(0, limit),
      failed: report.failed.slice(0, limit),
      skipped: report.skipped.slice(0, limit),
      inFlight: report.inFlight.slice(0, limit),
      truncated: morningTruncated,
    },
    notificationPlan: {
      schema: plan.schema,
      id: plan.id,
      generatedAt: plan.generatedAt,
      timezone: plan.timezone,
      viewerId: plan.viewerId,
      quietHours: plan.quietHours,
      counts: {
        evaluatedCandidates: candidatesEvaluated,
        notifications: plan.notifications.length,
        suppressed: plan.suppressed.length,
        deferred: plan.deferred.length,
        digestItems: plan.digest.items.length,
        proposedStateSeen: plan.state.seen.length,
      },
      notifications: plan.notifications.slice(0, limit),
      suppressed: plan.suppressed.slice(0, limit),
      deferred: plan.deferred.slice(0, limit),
      digest: { ...plan.digest, items: plan.digest.items.slice(0, limit) },
      proposedState: {
        schema: plan.state.schema,
        updatedAt: plan.state.updatedAt,
        seen: plan.state.seen.slice(0, limit),
      },
      truncated: planTruncated,
    },
    limits: {
      limit,
      defaultLimit: limits.defaultLimit,
      maxLimit: limits.maxLimit,
      maxCandidateEvents: limits.maxCandidateEvents,
      maxWindowMs: limits.maxWindowMs,
      sourceEventsInWindow,
      candidatesEvaluated,
      truncated,
      sourceEventsTruncated,
    },
    limitations: [...MISSION_CONTROL_NOTIFICATION_PLAN_LIMITATIONS],
    redaction,
  };
}
