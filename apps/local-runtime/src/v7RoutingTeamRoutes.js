// =========================================================================
// V7 B2 (provider inventory/routing) + B3 (Auto Team) owner HTTP surface.
//
// Every route is on the central auth gate's owner-only branch: with auth
// configured signed-out is 401 auth/not-signed-in and a signed-in non-owner
// is 403 authz/route-not-wired. No body actor/owner/tenant is trusted except
// the documented `editor` label, which only ever marks a non-owner planning
// edit (it can never change an envelope or workflow refs).
//
// These endpoints are PLANNING surfaces only: routing decisions are
// read-only and never call/charge/mutate a provider; Auto Team assignment
// and ownership/handoff records never dispatch or delegate actual work.
// Durable state lives in `v7.routing.state.v1` and `v7.team.state.v1`
// (existing workforce_settings KV table, no migration).
// =========================================================================
//
// Extracted verbatim from app.js (APPJS-EXTRACTION-1) — the route
// registrations, order and v7RtError/v7RtGet/v7RtPost helper bodies are
// unchanged. app.js calls this registrar once at the exact original sequence
// point; the Auto Team explain route is registered immediately after it.

import { v7RoutingTeamErrorStatus } from './v7RoutingTeamRuntime.js';

export function registerV7RoutingTeamRoutes(app, { v7RoutingTeam, v7JsonBody, v7BadBody }) {
  const v7RtError = (c, error) => {
    const code = typeof error?.code === 'string' ? error.code : 'v7/error';
    return c.json({ error: error?.message ?? 'v7 routing/team error', code }, v7RoutingTeamErrorStatus(error));
  };
  const v7RtGet = (c, fn) => {
    try { c.header('cache-control', 'no-store'); return c.json(fn()); } catch (error) { return v7RtError(c, error); }
  };
  const v7RtPost = async (c, fn) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(fn(parsed.body)); } catch (error) { return v7RtError(c, error); }
  };

  // ---- B2: provider inventory / runtime observations / policy -------------
  app.get('/api/v1/v7/routing/status', (c) => v7RtGet(c, () => v7RoutingTeam.routingStatus()));
  app.get('/api/v1/v7/routing/state', (c) => v7RtGet(c, () => ({
    ...v7RoutingTeam.routingStatus(),
    inventory: v7RoutingTeam.getRoutingInventory().inventory,
  })));
  app.get('/api/v1/v7/routing/inventory', (c) => v7RtGet(c, () => v7RoutingTeam.getRoutingInventory()));
  app.post('/api/v1/v7/routing/inventory', (c) => v7RtPost(c, (body) => v7RoutingTeam.replaceRoutingInventory(body)));
  app.get('/api/v1/v7/routing/inventory/:id', (c) => v7RtGet(c, () => v7RoutingTeam.getRoutingEntry(c.req.param('id'))));
  app.put('/api/v1/v7/routing/inventory/:id', (c) => v7RtPost(c, (body) => v7RoutingTeam.putRoutingEntry(c.req.param('id'), body)));
  app.post('/api/v1/v7/routing/inventory/:id/state', (c) => v7RtPost(c, (body) => v7RoutingTeam.patchRoutingEntryState(c.req.param('id'), body)));
  app.get('/api/v1/v7/routing/runtime', (c) => v7RtGet(c, () => v7RoutingTeam.getRoutingRuntime()));
  app.put('/api/v1/v7/routing/runtime', (c) => v7RtPost(c, (body) => v7RoutingTeam.putRoutingRuntime(body)));
  app.post('/api/v1/v7/routing/outcomes', (c) => v7RtPost(c, (body) => v7RoutingTeam.recordRoutingOutcome(body)));
  app.get('/api/v1/v7/routing/policy', (c) => v7RtGet(c, () => v7RoutingTeam.getRoutingPolicy()));
  app.put('/api/v1/v7/routing/policy', (c) => v7RtPost(c, (body) => v7RoutingTeam.putRoutingPolicy(body)));
  app.post('/api/v1/v7/routing/decide', (c) => v7RtPost(c, (body) => v7RoutingTeam.decideRoute(body)));
  app.get('/api/v1/v7/routing/explain', (c) => v7RtGet(c, () => v7RoutingTeam.explainRoute(c.req.url)));
  app.get('/api/v1/v7/routing/updates/plan', (c) => v7RtGet(c, () => v7RoutingTeam.explainUpdatePlan(c.req.url)));
  app.post('/api/v1/v7/routing/checkpoints/validate', (c) => v7RtPost(c, (body) => v7RoutingTeam.validateCheckpoint(body)));
  app.post('/api/v1/v7/routing/handoff/plan', (c) => v7RtPost(c, (body) => v7RoutingTeam.planProviderHandoff(body)));

  // ---- B3: Auto Team workspace templates / planning agents ---------------
  app.get('/api/v1/v7/team/status', (c) => v7RtGet(c, () => v7RoutingTeam.teamStatus()));
  app.get('/api/v1/v7/team/workspaces', (c) => v7RtGet(c, () => v7RoutingTeam.listWorkspaces()));
  app.post('/api/v1/v7/team/workspaces', (c) => v7RtPost(c, (body) => v7RoutingTeam.createWorkspaceConfig(body)));
  app.get('/api/v1/v7/team/workspaces/:workspaceId', (c) => v7RtGet(c, () => v7RoutingTeam.getWorkspaceConfig(c.req.param('workspaceId'))));
  app.patch('/api/v1/v7/team/workspaces/:workspaceId', (c) => v7RtPost(c, (body) => v7RoutingTeam.updateWorkspaceConfig(c.req.param('workspaceId'), body)));
  app.delete('/api/v1/v7/team/workspaces/:workspaceId', (c) => v7RtPost(c, (body) => v7RoutingTeam.deleteWorkspaceConfig(c.req.param('workspaceId'), body)));
  app.post('/api/v1/v7/team/workspaces/:workspaceId/delete', (c) => v7RtPost(c, (body) => v7RoutingTeam.deleteWorkspaceConfig(c.req.param('workspaceId'), body)));
  app.get('/api/v1/v7/team/agents', (c) => v7RtGet(c, () => v7RoutingTeam.listAgents()));
  app.put('/api/v1/v7/team/agents', (c) => v7RtPost(c, (body) => v7RoutingTeam.putAgents(body)));

  // ---- B3: team plans (create/edit/assign/activate/schedule/validate) -----
  app.get('/api/v1/v7/team/plans', (c) => v7RtGet(c, () => v7RoutingTeam.listPlans({ workspaceId: c.req.query('workspaceId') })));
  app.post('/api/v1/v7/team/plans', (c) => v7RtPost(c, (body) => v7RoutingTeam.createPlan(body)));
  app.get('/api/v1/v7/team/plans/:planId', (c) => v7RtGet(c, () => v7RoutingTeam.getPlan(c.req.param('planId'), { workspaceId: c.req.query('workspaceId') })));
  app.patch('/api/v1/v7/team/plans/:planId', (c) => v7RtPost(c, (body) => v7RoutingTeam.editPlan(c.req.param('planId'), body)));
  app.post('/api/v1/v7/team/plans/:planId/edit', (c) => v7RtPost(c, (body) => v7RoutingTeam.editPlan(c.req.param('planId'), body)));
  app.patch('/api/v1/v7/team/plans/:planId/tasks/:taskId', (c) => v7RtPost(c, (body) => v7RoutingTeam.updatePlanTask(c.req.param('planId'), c.req.param('taskId'), body)));
  app.post('/api/v1/v7/team/plans/:planId/assign', (c) => v7RtPost(c, (body) => v7RoutingTeam.assignPlan(c.req.param('planId'), body)));
  app.post('/api/v1/v7/team/plans/:planId/activate', (c) => v7RtPost(c, (body) => v7RoutingTeam.activatePlan(c.req.param('planId'), body)));
  app.get('/api/v1/v7/team/plans/:planId/schedule', (c) => v7RtGet(c, () => v7RoutingTeam.schedulePlan(c.req.param('planId'), {})));
  app.post('/api/v1/v7/team/plans/:planId/schedule', (c) => v7RtPost(c, (body) => v7RoutingTeam.schedulePlan(c.req.param('planId'), body)));
  app.get('/api/v1/v7/team/plans/:planId/validate', (c) => v7RtGet(c, () => v7RoutingTeam.validatePlan(c.req.param('planId'), { requireOwners: c.req.query('requireOwners') === '1' })));
  app.post('/api/v1/v7/team/plans/:planId/validate', (c) => v7RtPost(c, (body) => v7RoutingTeam.validatePlan(c.req.param('planId'), body)));

  // ---- B3: ownership / handoff (planning records only) --------------------
  app.get('/api/v1/v7/team/plans/:planId/ownership', (c) => v7RtGet(c, () => v7RoutingTeam.getOwnership(c.req.param('planId'))));
  app.post('/api/v1/v7/team/plans/:planId/ownership/grant', (c) => v7RtPost(c, (body) => v7RoutingTeam.grantOwnership(c.req.param('planId'), body)));
  app.post('/api/v1/v7/team/plans/:planId/ownership/transfer', (c) => v7RtPost(c, (body) => v7RoutingTeam.transferOwnership(c.req.param('planId'), body)));
  app.post('/api/v1/v7/team/plans/:planId/ownership/revoke', (c) => v7RtPost(c, (body) => v7RoutingTeam.revokeOwnership(c.req.param('planId'), body)));
  app.post('/api/v1/v7/team/plans/:planId/ownership/check', (c) => v7RtPost(c, (body) => v7RoutingTeam.checkWriteAuthority(c.req.param('planId'), body)));
  app.post('/api/v1/v7/team/plans/:planId/handoffs', (c) => v7RtPost(c, (body) => v7RoutingTeam.issueHandoff(c.req.param('planId'), body)));
  app.get('/api/v1/v7/team/plans/:planId/handoffs', (c) => v7RtGet(c, () => v7RoutingTeam.listHandoffs(c.req.param('planId'))));
  app.post('/api/v1/v7/team/handoffs/:handoffId/validate', (c) => v7RtGet(c, () => v7RoutingTeam.validateHandoffRecord(c.req.param('handoffId'))));
  app.get('/api/v1/v7/team/handoffs/:handoffId/validate', (c) => v7RtGet(c, () => v7RoutingTeam.validateHandoffRecord(c.req.param('handoffId'))));

  // ---- B3: independent review (findings / resubmission / bounded repair) --
  app.get('/api/v1/v7/team/reviews', (c) => v7RtGet(c, () => v7RoutingTeam.listReviews({ planId: c.req.query('planId') })));
  app.get('/api/v1/v7/team/reviews/:reviewId', (c) => v7RtGet(c, () => v7RoutingTeam.getReview(c.req.param('reviewId'))));
  app.post('/api/v1/v7/team/plans/:planId/reviews', (c) => v7RtPost(c, (body) => v7RoutingTeam.openReview(c.req.param('planId'), body)));
  app.get('/api/v1/v7/team/plans/:planId/reviews', (c) => v7RtGet(c, () => v7RoutingTeam.listReviews({ planId: c.req.param('planId') })));
  app.post('/api/v1/v7/team/reviews/:reviewId/findings', (c) => v7RtPost(c, (body) => v7RoutingTeam.addReviewFinding(c.req.param('reviewId'), body)));
  app.post('/api/v1/v7/team/reviews/:reviewId/findings/:findingId/resolve', (c) => v7RtPost(c, (body) => v7RoutingTeam.resolveReviewFinding(c.req.param('reviewId'), c.req.param('findingId'), body)));
  app.post('/api/v1/v7/team/reviews/:reviewId/resubmit', (c) => v7RtPost(c, (body) => v7RoutingTeam.resubmitReview(c.req.param('reviewId'), body)));
  app.post('/api/v1/v7/team/reviews/:reviewId/decision', (c) => v7RtPost(c, (body) => v7RoutingTeam.decideReview(c.req.param('reviewId'), body)));
}
