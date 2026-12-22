// Shall Control Center — prompt queue HTTP presenter (V7.1 P0-02 extraction).
//
// Explicit adapter for the HTTP response shaping that used to live inside
// promptQueueUseCases.js (queueErrorResponse, queueReplayResponse). It only
// maps domain results/errors to Hono responses: no SQL, no domain policy and
// no queue state changes. Queue/Goal use-case modules never import this file;
// promptQueueRoutes.js and app.js receive the presenter instance explicitly.
//
// Contract: createPromptQueuePresenter({ QueueError, GoalError, productError,
// authzErrorResponse }) -> response helpers. productError is read lazily
// because app.js defines it after the queue composition block.
export function createPromptQueuePresenter(deps) {
  const { QueueError, GoalError } = deps;
  const productError = (...args) => deps.productError(...args);
  const authzErrorResponse = deps.authzErrorResponse;

  const queueErrorResponse = (c, error) => {
    if (error instanceof QueueError) return c.json({ error: error.message, code: error.code, ...error.extra }, error.status);
    if (error instanceof GoalError || error?.name === 'GoalError') {
      return c.json({ error: error.message, code: error.code ?? 'goals/error', details: error.details ?? {} }, Number.isInteger(error.status) ? error.status : 400);
    }
    if (error?.name === 'PrincipalAuthorizationError' && error.queueAuthzHandled === true && typeof authzErrorResponse === 'function') {
      return authzErrorResponse(c, error);
    }
    return productError(c, error);
  };
  const queueReplayResponse = (c, record) => c.json({ ...record.result, idempotent: true }, record.status ?? 200);
  // A use case returns { status, body } for a normal outcome or { replay } when
  // the idempotency ledger has a matching record for the same command.
  const presentQueueResult = (c, result) => (result?.replay
    ? queueReplayResponse(c, result.replay)
    : c.json(result.body, result.status));
  // Successful but unexpected errors keep propagating to the same upstream
  // handler as before; only queue/Goal/authz errors become HTTP responses.
  const isQueueFacingError = (error) => error instanceof QueueError
    || error instanceof GoalError || error?.name === 'GoalError'
    || (error?.name === 'PrincipalAuthorizationError' && error.queueAuthzHandled === true);
  const queueErrorResponseOrRethrow = (c, error) => {
    if (!isQueueFacingError(error)) throw error;
    return queueErrorResponse(c, error);
  };

  return { queueErrorResponse, queueReplayResponse, presentQueueResult, queueErrorResponseOrRethrow };
}
