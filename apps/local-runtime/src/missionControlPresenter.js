// Shall Control Center — Mission Control HTTP presenter (V7.1 P0-02 extraction).
//
// Thin HTTP-shaped helpers that used to sit in app.js beside the Mission
// Control routes: v7 orchestration query normalization, the v7 orchestration
// error envelope and JSON-object body parsing. It only reads the Hono request
// and writes Hono responses; no SQL, no domain policy and no state changes.
//
// The Night Shift routes (still composed in app.js) keep using the exact same
// v7OrchQuery/v7OrchError/v7OrchBody helpers from this instance, so there is
// one definition of the shared orchestration HTTP contract.
import { v7OrchestrationErrorStatus } from './v7Orchestration.js';

export function createMissionControlPresenter({ v7JsonBody } = {}) {
  if (typeof v7JsonBody !== 'function') {
    throw new Error('createMissionControlPresenter requires the v7 JSON body helper');
  }

  const v7OrchError = (c, error) => {
    const code = typeof error?.code === 'string' ? error.code : 'v7/error';
    return c.json({ error: error?.message ?? 'v7 orchestration error', code }, v7OrchestrationErrorStatus(error));
  };

  const v7OrchQuery = (c) => {
    const query = { ...c.req.query() };
    for (const key of ['workspaceId', 'workspaceIds', 'workspace', 'workspaces',
      'projectId', 'projectIds', 'project', 'projects', 'agent', 'agentId', 'agentIds', 'agents',
      'state', 'states', 'priority', 'priorities', 'from', 'since', 'to', 'until']) {
      let values = null;
      try { values = c.req.queries?.(key) ?? null; } catch { values = null; }
      if (Array.isArray(values) && values.length > 1) {
        query[key] = values.flatMap((value) => String(value).split(',').map((part) => part.trim()).filter(Boolean));
      }
    }
    return query;
  };

  const v7OrchBody = async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return { ok: false };
    return parsed;
  };

  // A use case returns { status, body }; the route writes it unchanged.
  const presentResult = (c, result) => c.json(result.body, result.status);

  return { v7OrchError, v7OrchQuery, v7OrchBody, presentResult };
}
