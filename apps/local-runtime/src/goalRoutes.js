// Shall Control Center — Goals HTTP routes (V7.1 P0-01 extraction).
//
// Thin transport adapters only: parse the request body/params, derive the
// verified session actor (via the composition-root adapter), call a Goals use
// case, and map results/errors to HTTP. The route registrations were moved
// verbatim from app.js; the central auth gate still runs before every handler.
//
// deps:
//   useCases: createGoalUseCases(env) result
//   actorFor(c): verified session principal id, else legacy bootstrap owner
//   errorResponse(c, error): queueErrorResponse (QueueError / GoalError mapping)
//   accessibleGoalIds(authContext): authz-accessible goal ids (read)
export function registerGoalRoutes(app, { useCases, actorFor, errorResponse, accessibleGoalIds }) {
  const actor = (c) => actorFor(c);

  app.get('/api/v1/goals', (c) => {
    try {
      const flag = (name) => ['1', 'true'].includes(String(c.req.query(name) ?? '').toLowerCase());
      const workspaceId = c.req.query('workspaceId') || undefined;
      const projectId = c.req.query('projectId') || undefined;
      const state = c.req.query('state') || undefined;
      const ownerUserId = c.req.query('ownerUserId') || undefined;
      const authContext = c.get('authContext') ?? null;
      const listed = useCases.listGoals({
        actorId: actor(c), workspaceId, projectId, state, ownerUserId,
        includeArchived: flag('includeArchived'), includeDeleted: flag('includeDeleted'),
        accessibleGoalIds: authContext ? accessibleGoalIds(authContext) : null,
      });
      return c.json(listed);
    } catch (error) { return errorResponse(c, error); }
  });
  app.post('/api/v1/goals', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const result = useCases.createGoal({ actorId: actor(c), body, authConfigured: Boolean(c.get('authContext')) });
      return c.json(result, 201);
    } catch (error) { return errorResponse(c, error); }
  });
  app.get('/api/v1/goals/:id', (c) => {
    try { return c.json({ goal: useCases.getGoal({ goalId: c.req.param('id'), actorId: actor(c) }) }); }
    catch (error) { return errorResponse(c, error); }
  });
  app.post('/api/v1/goals/:id/revise', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(useCases.reviseGoal({ goalId: c.req.param('id'), actorId: actor(c), body })); }
    catch (error) { return errorResponse(c, error); }
  });
  app.post('/api/v1/goals/:id/activate', async (c) => {
    await c.req.json().catch(() => ({}));
    try { return c.json(useCases.activateGoal({ goalId: c.req.param('id'), actorId: actor(c) })); }
    catch (error) { return errorResponse(c, error); }
  });
  app.post('/api/v1/goals/:id/pause', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json(useCases.pauseGoal({ goalId: c.req.param('id'), actorId: actor(c), reason: body.reason ?? null }));
    } catch (error) { return errorResponse(c, error); }
  });
  app.post('/api/v1/goals/:id/resume', async (c) => {
    try { return c.json(useCases.resumeGoal({ goalId: c.req.param('id'), actorId: actor(c) })); }
    catch (error) { return errorResponse(c, error); }
  });
  const goalDeleteHandler = async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json(useCases.deleteGoal({
        goalId: c.req.param('id'), actorId: actor(c),
        reason: body.reason ?? c.req.query('reason') ?? null,
        hard: body.hard === true, mode: body.mode,
      }));
    } catch (error) { return errorResponse(c, error); }
  };
  app.delete('/api/v1/goals/:id', goalDeleteHandler);
  app.post('/api/v1/goals/:id/delete', goalDeleteHandler);
  app.post('/api/v1/goals/:id/restore', async (c) => {
    try { return c.json(useCases.restoreGoal({ goalId: c.req.param('id'), actorId: actor(c) })); }
    catch (error) { return errorResponse(c, error); }
  });
  app.post('/api/v1/goals/:id/attach', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const result = useCases.attachGoal({
        goalId: c.req.param('id'), actorId: actor(c),
        promptRunId: body.promptRunId ?? null, conversationId: body.conversationId ?? null,
      });
      return c.json(result, result.duplicate ? 200 : 201);
    } catch (error) { return errorResponse(c, error); }
  });
  app.post('/api/v1/goals/:id/detach', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json(useCases.detachGoal({ goalId: c.req.param('id'), actorId: actor(c), body }));
    } catch (error) { return errorResponse(c, error); }
  });
  app.post('/api/v1/goals/:id/evidence', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json(useCases.addEvidence({ goalId: c.req.param('id'), actorId: actor(c), body }), 201);
    } catch (error) { return errorResponse(c, error); }
  });
  app.post('/api/v1/goals/:id/verify', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(useCases.verifyCriterion({ goalId: c.req.param('id'), actorId: actor(c), body })); }
    catch (error) { return errorResponse(c, error); }
  });
  app.get('/api/v1/goals/:id/progress', (c) => {
    try { return c.json(useCases.goalProgress({ goalId: c.req.param('id'), actorId: actor(c) })); }
    catch (error) { return errorResponse(c, error); }
  });
  app.post('/api/v1/goals/:id/transition', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(useCases.transitionGoal({ goalId: c.req.param('id'), actorId: actor(c), body })); }
    catch (error) { return errorResponse(c, error); }
  });
  app.post('/api/v1/goals/:id/complete', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(useCases.completeGoal({ goalId: c.req.param('id'), actorId: actor(c), body })); }
    catch (error) { return errorResponse(c, error); }
  });
  app.post('/api/v1/goals/:id/archive', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(useCases.archiveGoal({ goalId: c.req.param('id'), actorId: actor(c), body })); }
    catch (error) { return errorResponse(c, error); }
  });
  app.get('/api/v1/goals/:id/history', (c) => {
    try { return c.json(useCases.historyGoal({ goalId: c.req.param('id'), actorId: actor(c) })); }
    catch (error) { return errorResponse(c, error); }
  });
  app.get('/api/v1/goals/:id/integrity', (c) => {
    try { return c.json(useCases.integrityGoal({ goalId: c.req.param('id'), actorId: actor(c) })); }
    catch (error) { return errorResponse(c, error); }
  });
  app.post('/api/v1/goals/:id/meet-checkpoint', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(useCases.meetCheckpoint({ goalId: c.req.param('id'), actorId: actor(c), body })); }
    catch (error) { return errorResponse(c, error); }
  });
  app.post('/api/v1/goals/:id/approve', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try { return c.json(useCases.approveGoal({ goalId: c.req.param('id'), actorId: actor(c), body })); }
    catch (error) { return errorResponse(c, error); }
  });
}
