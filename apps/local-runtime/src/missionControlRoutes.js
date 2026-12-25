// Vanthor — Mission Control / morning report / actionable
// approval HTTP routes (V7.1 P0-02 extraction).
//
// Thin transport adapters moved verbatim out of app.js: the registrations,
// request query/body reads and response/error mapping are unchanged. All
// domain logic is in missionControlUseCases.js (injected as `useCases`), all
// SQL is in missionControlRepository.js, and HTTP-only helpers are in
// missionControlPresenter.js. The central auth gate in app.js still runs
// before every handler.
//
// Two registration functions keep the exact original registration points in
// app.js:
//   registerApprovalRoutes(app, { useCases, actorFor })       — at the old
//     /api/v1/approvals inbox block (before v7Orchestration exists);
//   registerMissionControlRoutes(app, { useCases, presenter, orchestration })
//     — at the old D1 Mission Control / morning report block.
//
// Approval routes (3):
//   GET  /api/v1/approvals
//   POST /api/v1/approvals
//   POST /api/v1/approvals/:id/decide
// Mission Control routes (2):
//   GET  /api/v1/v7/mission-control
//   GET  /api/v1/v7/morning-report
// The GET-only notification-plan projection (below) lives in its own module
// (missionControlNotificationPlanRoutes.js) and is registered here so app.js
// keeps the single existing composition point and its pinned line count.

import { registerMissionControlNotificationPlanRoute } from './missionControlNotificationPlanRoutes.js';

export function registerApprovalRoutes(app, { useCases, actorFor }) {
  // --- Approval workflow (spec §45–§46). Pending items surface on the shell. ---
  // V7 C1: auth-mode `step`/`criterion` targets now resolve through w58
  // (principalAuthorization resolves the exact current goal revision), the
  // actor is always the DB-derived principal (body actor/approver/
  // requestedBy/decidedBy are ignored), and a decision can carry the digest
  // it was shown. Additive display context comes from approval.context audit
  // rows; it is never an authority for a decision.
  app.get('/api/v1/approvals', (c) => {
    return c.json(useCases.listApprovals({
      status: c.req.query('status') ?? null,
      authContext: c.get('authContext') ?? null,
    }));
  });

  app.post('/api/v1/approvals', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const result = useCases.requestApproval({ body, actorId: actorFor(c) });
    return c.json(result.body, result.status);
  });

  app.post('/api/v1/approvals/:id/decide', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const result = useCases.decideApproval({ id: c.req.param('id'), body, actorId: actorFor(c) });
    return c.json(result.body, result.status);
  });
}

export function registerMissionControlRoutes(app, { useCases, presenter, orchestration }) {
  // ---- V7 D1 Mission Control / morning report ------------------------------
  // Owner-only through the existing central auth gate: signed-out -> 401
  // auth/not-signed-in, signed-in non-owner -> 403 authz/route-not-wired (the
  // gate's explicit instance-owner fallthrough). The service itself is bound
  // to bootstrap.owner.id and only reads that owner's tenant; no caller actor/
  // owner/tenant is trusted.
  app.get('/api/v1/v7/mission-control', (c) => {
    try { return c.json(useCases.decorateV7MissionApprovals(orchestration.missionControl(presenter.v7OrchQuery(c)), c.get('authContext') ?? null)); } catch (error) { return presenter.v7OrchError(c, error); }
  });
  app.get('/api/v1/v7/morning-report', (c) => {
    try { return c.json(useCases.decorateV7MorningDecisions(orchestration.morningReport(presenter.v7OrchQuery(c)), c.get('authContext') ?? null)); } catch (error) { return presenter.v7OrchError(c, error); }
  });
  registerMissionControlNotificationPlanRoute(app, { orchestration });
}
