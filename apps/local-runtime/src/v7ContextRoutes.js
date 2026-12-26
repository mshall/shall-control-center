// =========================================================================
// V7 C3 Context Manager owner HTTP surface (APPJS-EXTRACTION-4).
//
// The 23 /api/v1/v7/context/* routes below were moved verbatim from app.js,
// in their original order and with their original handler bodies. app.js
// calls this registrar once at the exact original sequence point; the central
// auth gate still runs before every handler.
//
// Owner-only through the existing central auth gate: signed-out -> 401
// auth/not-signed-in, signed-in non-owner -> 403 authz/route-not-wired (the
// gate's explicit instance-owner fallthrough; no per-route branch is added).
// No handler trusts an actor/owner/approvedBy/currentRequirements field or a
// filesystem path from the caller: actor/owner are server-derived.
// =========================================================================

export function registerV7ContextRoutes(app, { v7ContextBackup, v7JsonBody, v7BadBody, v7CbError }) {
  app.get('/api/v1/v7/context/status', (c) => {
    try { return c.json(v7ContextBackup.context.status()); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/context/entries', (c) => {
    try { return c.json(v7ContextBackup.context.list(c.req.query())); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/entries', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.context.create(parsed.body), 201); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/context/entries/:id', (c) => {
    try { return c.json(v7ContextBackup.context.get(c.req.param('id'))); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/entries/:id/approve', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.context.approve(c.req.param('id'), parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/entries/:id/edit', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.context.edit(c.req.param('id'), parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/entries/:id/pin', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.context.pin(c.req.param('id'), parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/entries/:id/exclude', (c) => {
    try { return c.json(v7ContextBackup.context.exclude(c.req.param('id'))); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/entries/:id/expire', (c) => {
    try { return c.json(v7ContextBackup.context.expire(c.req.param('id'))); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/entries/:id/revoke', (c) => {
    try { return c.json(v7ContextBackup.context.revoke(c.req.param('id'))); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/entries/:id/review', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.context.review(c.req.param('id'), parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/entries/:id/transfer', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.context.transfer(c.req.param('id'), parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.delete('/api/v1/v7/context/entries/:id', (c) => {
    try { return c.json(v7ContextBackup.context.remove(c.req.param('id'))); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/entries/:id/delete', (c) => {
    try { return c.json(v7ContextBackup.context.remove(c.req.param('id'))); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/rebuild', (c) => {
    try { return c.json(v7ContextBackup.context.rebuild()); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/retrieve', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.context.retrieve(parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/summarize', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.context.summarize(parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/context/policies', (c) => {
    try { return c.json(v7ContextBackup.context.listPolicies()); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/context/policies/:projectId', (c) => {
    try { return c.json(v7ContextBackup.context.getPolicy(c.req.param('projectId'))); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/policies', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.context.setPolicy(parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/context/export', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json({ bundle: v7ContextBackup.context.exportBundle(parsed.body) }); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/context/audit', (c) => {
    try { return c.json(v7ContextBackup.context.audit(c.req.query())); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/context/diagnostics', (c) => {
    try { return c.json(v7ContextBackup.context.diagnostics()); } catch (error) { return v7CbError(c, error); }
  });
}
