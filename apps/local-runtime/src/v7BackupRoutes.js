// =========================================================================
// V7 C4 encrypted backup owner HTTP surface (APPJS-EXTRACTION-4).
//
// The 16 /api/v1/v7/backups/* routes below were moved verbatim from app.js,
// in their original order and with their original handler bodies. app.js
// calls this registrar once at the exact original sequence point; the central
// auth gate still runs before every handler.
//
// Owner-only through the existing central auth gate: signed-out -> 401
// auth/not-signed-in, signed-in non-owner -> 403 authz/route-not-wired (the
// gate's explicit instance-owner fallthrough; no per-route branch is added).
// No handler trusts an actor/owner/approvedBy/currentRequirements field or a
// filesystem path from the caller: actor/owner are server-derived, backup
// archives are addressed by stored id and restore selection is validated
// against the archive manifest.
// =========================================================================

export function registerV7BackupRoutes(app, { v7ContextBackup, v7JsonBody, v7BadBody, v7CbError, v7BoundaryFacadeOn, v7SinkGate, v7SinkBlocked, v7SinkBodySha256 }) {
  // ---- C4 encrypted backup routes ------------------------------------------
  // Static paths are registered before '/backups/:id' so 'status', 'sources',
  // 'staging', 'security' and 'retention' can never be parsed as a backup id.
  app.get('/api/v1/v7/backups/status', (c) => {
    try { return c.json(v7ContextBackup.backups.status()); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/backups/sources', (c) => {
    try { return c.json(v7ContextBackup.backups.sources()); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/backups/security', (c) => {
    try { return c.json(v7ContextBackup.backups.security()); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/backups/security', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    if (v7BoundaryFacadeOn) {
      const bodySha256 = v7SinkBodySha256(parsed.body ?? {});
      const gate = await v7SinkGate(c, { kind: 'backup_security_set', operationKey: `backup-security:${bodySha256.slice(0, 24)}`, classification: 'confidential', destination: { id: 'local:backup', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/v7/backups/security', bodySha256 } });
      if (!gate.allowed) return v7SinkBlocked(c, gate);
    }
    try { return c.json(v7ContextBackup.backups.setSecurity(parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/backups/staging', (c) => {
    try { return c.json(v7ContextBackup.backups.listStaging()); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/backups/staging/:stagingId', (c) => {
    try { return c.json(v7ContextBackup.backups.getStaging(c.req.param('stagingId'))); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/backups/staging/:stagingId/commit', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    if (v7BoundaryFacadeOn) {
      const stagingId = c.req.param('stagingId');
      const body = parsed.body ?? {};
      const target = body.target === undefined ? 'restore-dir' : body.target;
      const gate = await v7SinkGate(c, { kind: 'backup_restore_commit', operationKey: `backup-commit:${stagingId}`, classification: target === 'live' ? 'confidential' : 'internal', destination: { id: 'local:backup', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/v7/backups/staging/:stagingId/commit', stagingId, target: typeof target === 'string' ? target : null, confirm: body.confirm === true, bodySha256: v7SinkBodySha256(body) }, });
      if (!gate.allowed) return v7SinkBlocked(c, gate);
    }
    try { return c.json(v7ContextBackup.backups.commit(c.req.param('stagingId'), parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/backups/staging/:stagingId/discard', async (c) => {
    if (v7BoundaryFacadeOn) {
      const stagingId = c.req.param('stagingId');
      const blocker = await v7SinkGate(c, { kind: 'backup_discard_staging', operationKey: `backup-discard:${stagingId}`, classification: 'confidential', destination: { id: 'local:backup', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/v7/backups/staging/:stagingId/discard', stagingId } });
      if (!blocker.allowed) return v7SinkBlocked(c, blocker);
    }
    try { return c.json(v7ContextBackup.backups.discardStaging(c.req.param('stagingId'))); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/backups/retention/plan', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.backups.retentionPlan(parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/backups/retention/apply', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    if (v7BoundaryFacadeOn) {
      const body = parsed.body ?? {};
      const gate = await v7SinkGate(c, { kind: 'backup_retention_apply', operationKey: `backup-retention-apply:${v7SinkBodySha256(body).slice(0, 24)}`, classification: 'internal', destination: { id: 'local:backup', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/v7/backups/retention/apply', bodySha256: v7SinkBodySha256(body) }, });
      if (!gate.allowed) return v7SinkBlocked(c, gate);
    }
    try { return c.json(v7ContextBackup.backups.applyRetention(parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/backups', (c) => {
    try { return c.json(v7ContextBackup.backups.list()); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/backups', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    if (v7BoundaryFacadeOn) {
      const bodySha256 = v7SinkBodySha256(parsed.body ?? {});
      const gate = await v7SinkGate(c, { kind: 'backup_create', operationKey: `backup-create:${bodySha256.slice(0, 24)}`, classification: 'internal', destination: { id: 'local:backup', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/v7/backups', bodySha256 } });
      if (!gate.allowed) return v7SinkBlocked(c, gate);
    }
    try { return c.json(v7ContextBackup.backups.create(parsed.body), 201); } catch (error) { return v7CbError(c, error); }
  });
  app.get('/api/v1/v7/backups/:id', (c) => {
    try { return c.json(v7ContextBackup.backups.get(c.req.param('id'))); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/backups/:id/verify', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.backups.verify(c.req.param('id'), parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/backups/:id/preview', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    try { return c.json(v7ContextBackup.backups.preview(c.req.param('id'), parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
  app.post('/api/v1/v7/backups/:id/stage', async (c) => {
    const parsed = await v7JsonBody(c);
    if (!parsed.ok) return v7BadBody(c);
    if (v7BoundaryFacadeOn) {
      const backupId = c.req.param('id');
      const bodySha256 = v7SinkBodySha256(parsed.body ?? {});
      const gate = await v7SinkGate(c, { kind: 'backup_stage', operationKey: `backup-stage:${backupId}:${bodySha256.slice(0, 24)}`, classification: 'confidential', destination: { id: 'local:backup', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/v7/backups/:id/stage', backupId, bodySha256 } });
      if (!gate.allowed) return v7SinkBlocked(c, gate);
    }
    try { return c.json(v7ContextBackup.backups.stage(c.req.param('id'), parsed.body)); } catch (error) { return v7CbError(c, error); }
  });
}
