// Shall Control Center — prompt queue HTTP routes (V7.1 P0-01 extraction,
// V7.1 P0-02 thin-transport split).
//
// The 22 prompt route registrations live here. This file is ONLY transport:
// parse the Hono request (body/params/query/header), resolve auth/scope via
// the composition-root adapters, call one promptQueueOperations.js use case,
// and respond through the presenter. It contains no SQL, no queue state
// transitions and no domain policy; those live in promptQueueOperations.js /
// promptQueueUseCases.js (repository: promptQueueRepository.js). The one
// exception is the V10 R05 owner-only POST /api/v1/prompts/:id/steer route:
// it delegates to the promptSteer service (promptSteer.js) which owns the same
// kind of SQL/transaction work behind promptQueueOperations-equivalent rules.
//
// deps are the live composition-root bindings (see registerPromptQueueRoutes
// call in app.js). No app.js import exists; no cycle is introduced.
import { PromptSteerError } from '../../../packages/shall-product/src/promptSteer.js';

export function registerPromptQueueRoutes(app, deps) {
  const { promptQueueOperations: operations, presenter, scopedProject, explicitProject, ownerIdForRequest, bootstrap, promptSteer } = deps;

  // Handlers that had a `try/catch` mapping (productError or queueErrorResponse)
  // keep that mapping through the presenter. Unknown errors still fall through
  // the presenter to the same productError adapter as before.
  const route = (fn) => async (c) => {
    try { return presenter.presentQueueResult(c, await fn(c)); }
    catch (error) { return presenter.queueErrorResponse(c, error); }
  };
  // POST /prompts historically converted only queue/Goal/authz errors and let
  // unexpected errors propagate unchanged.
  const routeStrict = (fn) => async (c) => {
    try { return presenter.presentQueueResult(c, await fn(c)); }
    catch (error) { return presenter.queueErrorResponseOrRethrow(c, error); }
  };
  // Handlers that had no catch at all keep letting unexpected errors propagate.
  const routeRaw = (fn) => async (c) => presenter.presentQueueResult(c, await fn(c));

  // Transport-only: derive the command id from the body or the Idempotency-Key
  // header. The use-case layer only ever sees the validated value.
  const queueCommandIdOf = (body, c) => {
    const raw = body?.commandId ?? c.req.header('idempotency-key') ?? null;
    if (raw == null) return { commandId: null };
    if (typeof raw !== 'string' || !raw.trim() || raw.length > 160) {
      return { error: 'commandId/Idempotency-Key must be a non-empty string of at most 160 characters' };
    }
    return { commandId: raw };
  };
  const scopeError = (scope) => ({ status: scope.status, body: { error: scope.error } });

  app.post('/api/v1/prompts', routeStrict(async (c) => {
    const body = await c.req.json().catch(() => ({}));
    // V6.4 A09: attribute the prompt context and all child records to the
    // verified session principal (legacy unconfigured mode keeps the owner).
    const authContext = c.get('authContext') ?? null;
    const actorUserId = authContext?.principal?.userId ?? bootstrap.owner.id;
    return operations.createPrompt({
      body, authContext, actorUserId,
      idempotencyKey: c.req.header('idempotency-key'),
      boundaryHeader: c.req.header('x-shall-execution-boundary'),
    });
  }));

  app.get('/api/v1/prompts', routeRaw((c) => operations.listPrompts({
    projectId: c.req.query('projectId'),
    rawLimit: c.req.query('limit'),
    rawOffset: c.req.query('offset'),
    rawOrder: c.req.query('order'),
    includeDeleted: c.req.query('includeDeleted'),
    authContext: c.get('authContext') ?? null,
  })));

  app.post('/api/v1/prompts/:id/cancel', routeRaw(async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return operations.cancelPrompt({ promptId: c.req.param('id'), body });
  }));

  app.patch('/api/v1/prompts/:id', route(async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return scopeError(scope);
    return operations.editPrompt({ promptId: c.req.param('id'), projectId: scope.projectId, body });
  }));
  app.get('/api/v1/prompts/:id/revisions', route((c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return scopeError(scope);
    return operations.listPromptRevisions({ promptId: c.req.param('id'), projectId: scope.projectId });
  }));
  app.patch('/api/v1/prompts/:id/backlog', route(async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return scopeError(scope);
    return operations.movePromptToBacklog({ promptId: c.req.param('id'), projectId: scope.projectId, body });
  }));
  app.patch('/api/v1/prompts/:id/priority', routeRaw(async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return scopeError(scope);
    return operations.setPromptPriority({ promptId: c.req.param('id'), projectId: scope.projectId, priority: body.priority });
  }));
  app.post('/api/v1/prompts/:id/release', routeRaw(async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return scopeError(scope);
    return operations.releasePrompt({ promptId: c.req.param('id'), projectId: scope.projectId, force: c.req.query('force') === '1' });
  }));
  app.post('/api/v1/prompts/:id/pause', routeRaw(async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return scopeError(scope);
    return operations.pausePrompt({ promptId: c.req.param('id'), projectId: scope.projectId });
  }));
  app.post('/api/v1/prompts/:id/retry', routeRaw(async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return scopeError(scope);
    return operations.retryPrompt({ promptId: c.req.param('id'), projectId: scope.projectId });
  }));

  // =========================================================================
  // V6.5 §3/§4 — inline queue atomic operations (additive).
  //   GET    /api/v1/prompts/:id?projectId=           single decorated run
  //   PATCH  /api/v1/prompts/:id/queue                in-place edit with expectedRevision
  //   DELETE /api/v1/prompts/:id/queue                atomic tombstone (POST …/queue/delete alias)
  //   POST   /api/v1/prompts/:id/queue/restore        short-window Undo (revalidates eligibility/order)
  //   POST   /api/v1/prompts/:id/send-now             real claim ahead of waiting work; onBusy chooses
  //                                                   block | next | parallel | replace
  // All accept commandId (or Idempotency-Key) for retry safety; the record is
  // stored in the existing workforce_settings KV table, never a new migration.
  // =========================================================================
  app.get('/api/v1/prompts/:id', routeRaw((c) => operations.getPrompt({
    promptId: c.req.param('id'), projectId: c.req.query('projectId') ?? null,
  })));
  app.patch('/api/v1/prompts/:id/queue', route(async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return scopeError(scope);
    const cmd = queueCommandIdOf(body, c);
    if (cmd.error) return { status: 400, body: { error: cmd.error } };
    return operations.editQueuePrompt({
      promptId: c.req.param('id'), projectId: scope.projectId, body,
      commandId: cmd.commandId, ownerId: ownerIdForRequest(c),
    });
  }));
  const queueDeleteHandler = route(async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return scopeError(scope);
    const cmd = queueCommandIdOf(body, c);
    if (cmd.error) return { status: 400, body: { error: cmd.error } };
    return operations.deleteQueuePrompt({
      promptId: c.req.param('id'), projectId: scope.projectId, body,
      commandId: cmd.commandId, ownerId: ownerIdForRequest(c), queryReason: c.req.query('reason'),
    });
  });
  app.delete('/api/v1/prompts/:id/queue', queueDeleteHandler);
  app.post('/api/v1/prompts/:id/queue/delete', queueDeleteHandler);
  app.post('/api/v1/prompts/:id/queue/restore', route(async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return scopeError(scope);
    const cmd = queueCommandIdOf(body, c);
    if (cmd.error) return { status: 400, body: { error: cmd.error } };
    return operations.restoreQueuePrompt({
      promptId: c.req.param('id'), projectId: scope.projectId, body,
      commandId: cmd.commandId, queryUndoToken: c.req.query('undoToken'),
    });
  }));
  app.post('/api/v1/prompts/:id/send-now', route(async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return scopeError(scope);
    const cmd = queueCommandIdOf(body, c);
    if (cmd.error) return { status: 400, body: { error: cmd.error } };
    return operations.sendNowPrompt({
      promptId: c.req.param('id'), projectId: scope.projectId, body, commandId: cmd.commandId,
    });
  }));

  // V10 R05 — owner-only durable Steer guidance for a QUEUED/WAITING prompt.
  // The transport only parses/scopes: the service re-checks the server-derived
  // authContext (instance owner), the explicit project, expectedRevision and
  // queued/waiting eligibility inside its own transaction. No scheduler or
  // status/lease/cancel field is touched; Stop is reported, never cleared.
  app.post('/api/v1/prompts/:id/steer', async (c) => {
    try {
      const body = await c.req.json().catch(() => ({}));
      const scope = scopedProject(c, body);
      if (scope.error) return c.json({ error: scope.error }, scope.status);
      const cmd = queueCommandIdOf(body, c);
      if (cmd.error) return c.json({ error: cmd.error }, 400);
      const result = promptSteer.steer({
        authContext: c.get('authContext') ?? null,
        promptId: c.req.param('id'), projectId: scope.projectId,
        expectedRevision: body.expectedRevision, guidance: body.guidance, commandId: cmd.commandId,
      });
      return c.json(result, 200);
    } catch (error) {
      if (error instanceof PromptSteerError) {
        return c.json({ error: error.message, code: error.code, ...error.details }, error.status);
      }
      return presenter.queueErrorResponse(c, error);
    }
  });
  // The Steer path is POST-only. Any other method (including OPTIONS/HEAD) gets
  // an explicit 405 + Allow: POST instead of Hono's generic 404; signed-out and
  // unauthorized callers are still stopped by the central auth gate first.
  app.all('/api/v1/prompts/:id/steer', (c) => c.json(
    { error: 'method not allowed', code: 'steer/method-not-allowed' }, 405, { Allow: 'POST' },
  ));

  app.get('/api/v1/prompts/:id/progress', route((c) => operations.promptProgress({
    promptId: c.req.param('id'), projectId: c.req.query('projectId') ?? null,
  })));
  app.post('/api/v1/prompts/:id/criteria', route(async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return operations.addPromptCriteria({ promptId: c.req.param('id'), body });
  }));
  app.get('/api/v1/prompts/:id/events', route((c) => operations.promptEvents({
    promptId: c.req.param('id'), projectId: c.req.query('projectId') ?? null,
  })));
  app.post('/api/v1/prompts/:id/requirements', route(async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return operations.addPromptRequirements({ promptId: c.req.param('id'), body });
  }));
  app.get('/api/v1/prompts/:id/traceability', route((c) => operations.promptTraceability({
    promptId: c.req.param('id'), projectId: c.req.query('projectId') ?? null,
  })));
}
