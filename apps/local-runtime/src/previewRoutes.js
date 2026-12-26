// =========================================================================
// V5.0 Managed Preview / Computer Use control state (APPJS-EXTRACTION-3).
//
// The 23 /api/v1/previews/* routes and previewRouteOwnerOnly middleware below
// were moved verbatim from app.js, in their original order and with their
// original handler bodies. app.js calls this registrar once at the original
// sequence point; the central auth gate still runs before every handler.
// The owner-only route gate stays as defence in depth: with auth configured
// only the instance owner is allowed; legacy no-auth local mode stays open.
// =========================================================================

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function registerPreviewRoutes(app, { previews, db, actionCenter, effectiveDataDir, productError, authRouteGateEnabled, authIsInstanceOwner, authGateDeny }) {
  // --- V5.0 Managed Preview / Computer Use control state ----------------------
  // Explicit owner gate AT ROUTE REGISTRATION (defence in depth next to the
  // explicit authGateAuthorizeRequest branch): no preview route relies only on
  // the generic instance-owner fallthrough. With auth unconfigured the legacy
  // single-owner local runtime has no session principal and stays open
  // exactly as before (all pre-V6.4 local tests depend on that).
  const previewRouteOwnerOnly = async (c, next) => {
    if (authRouteGateEnabled) {
      const ctx = c.get('authContext') ?? null;
      if (!ctx || ctx.kind !== 'session' || !authIsInstanceOwner(ctx)) {
        return authGateDeny(c, 403, 'authz/previews-owner-only',
          'managed previews and browser control are restricted to the instance owner');
      }
    }
    await next();
  };
  app.use('/api/v1/previews', previewRouteOwnerOnly);
  app.use('/api/v1/previews/*', previewRouteOwnerOnly);
  app.get('/api/v1/previews', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    return c.json({ sessions: previews.listSessions({ projectId, status: c.req.query('status') ?? null }) });
  });
  app.post('/api/v1/previews', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(previews.createSession(body), 201); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/previews/:id', (c) => { const s = previews.getSession(c.req.param('id')); const projectId = c.req.query('projectId') ?? null; if (!s || (projectId && s.projectId !== projectId)) return c.json({ error: 'preview session not found in the explicit project' }, 404); return c.json(s); });
  app.post('/api/v1/previews/:id/takeover', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(previews.takeover(c.req.param('id'), { actor: body.actor ?? 'owner' })); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/previews/:id/return-control', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(previews.returnControl(c.req.param('id'), { actor: body.actor ?? 'owner' })); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/previews/:id/pause', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(previews.pause(c.req.param('id'), { actor: body.actor ?? 'owner' })); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/previews/:id/resume', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(previews.resume(c.req.param('id'), { actor: body.actor ?? 'owner' })); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/previews/:id/instructions', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(previews.addInstruction(c.req.param('id'), body)); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/previews/:id/end', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(previews.end(c.req.param('id'), body)); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/previews/:id/revoke', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(previews.revoke(c.req.param('id'), body)); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/previews/:id/capture', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(await previews.capture(c.req.param('id'), body), 201); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/previews/:id/navigate', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(await previews.navigate(c.req.param('id'), body), 201); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/previews/:id/click', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(await previews.click(c.req.param('id'), body), 201); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/previews/:id/run', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(await previews.runSteps(c.req.param('id'), body), 201); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/previews/:id/script-runs', (c) => { const s = previews.getSession(c.req.param('id')); const projectId = c.req.query('projectId') ?? null; if (!s || (projectId && s.projectId !== projectId)) return c.json({ error: 'preview session not found in the explicit project' }, 404); return c.json({ runs: s.scriptRuns || [] }); });
  app.get('/api/v1/previews/:id/actions', (c) => { const s = previews.getSession(c.req.param('id')); const projectId = c.req.query('projectId') ?? null; if (!s || (projectId && s.projectId !== projectId)) return c.json({ error: 'preview session not found in the explicit project' }, 404); return c.json({ actions: previews.listActions(c.req.param('id')) }); });
  app.get('/api/v1/previews/:id/captures', (c) => { const s = previews.getSession(c.req.param('id')); const projectId = c.req.query('projectId') ?? null; if (!s || (projectId && s.projectId !== projectId)) return c.json({ error: 'preview session not found in the explicit project' }, 404); return c.json({ captures: previews.listCaptures(c.req.param('id')) }); });
  app.get('/api/v1/previews/captures/:cid/file', (c) => { const cap = previews.getCapture(c.req.param('cid')); const projectId = c.req.query('projectId'); if (!cap || !projectId || cap.project_id !== projectId) return c.json({ error: 'preview capture not found' }, 404); const abs = join(effectiveDataDir, cap.file_path); if (!existsSync(abs)) return c.json({ error: 'capture bytes missing on disk' }, 410); return new Response(readFileSync(abs), { headers: { 'content-type': 'image/png', 'cache-control': 'no-store' } }); });
  app.post('/api/v1/previews/captures/:cid/annotations', async (c) => { const body = await c.req.json().catch(() => ({})); const cap = previews.getCapture(c.req.param('cid')); if (!cap || (body.projectId && cap.project_id !== body.projectId)) return c.json({ error: 'preview capture not found in the explicit project' }, 404); try { return c.json(previews.addCaptureAnnotation(c.req.param('cid'), body), 201); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/previews/annotations/:id/status', async (c) => { const body = await c.req.json().catch(() => ({})); const row = db.prepare('SELECT project_id FROM preview_annotations WHERE id = ?').get(c.req.param('id')); if (row && body.projectId && row.project_id !== body.projectId) return c.json({ error: 'preview annotation not found in the explicit project' }, 404); try { return c.json(previews.updateCaptureAnnotation(c.req.param('id'), body)); } catch (error) { return productError(c, error); } });
  app.patch('/api/v1/previews/annotations/:id', async (c) => { const body = await c.req.json().catch(() => ({})); const row = db.prepare('SELECT project_id FROM preview_annotations WHERE id = ?').get(c.req.param('id')); if (row && body.projectId && row.project_id !== body.projectId) return c.json({ error: 'preview annotation not found in the explicit project' }, 404); try { return c.json(previews.editCaptureAnnotation(c.req.param('id'), body)); } catch (error) { return productError(c, error); } });
  app.delete('/api/v1/previews/annotations/:id', (c) => { const row = db.prepare('SELECT project_id FROM preview_annotations WHERE id = ?').get(c.req.param('id')); const projectId = c.req.query('projectId'); if (row && projectId && row.project_id !== projectId) return c.json({ error: 'preview annotation not found in the explicit project' }, 404); try { return c.json(previews.deleteCaptureAnnotation(c.req.param('id'))); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/previews/annotations/:id/action', async (c) => {
    const body = await c.req.json().catch(() => ({})); const ann = previews.getCaptureAnnotation(c.req.param('id'));
    if (!ann || (body.projectId && ann.projectId !== body.projectId)) return c.json({ error: 'preview annotation not found in the explicit project' }, 404);
    if (ann.actionItemId) return c.json({ error: 'annotation is already linked to an action item' }, 400);
    if (ann.status !== 'open') return c.json({ error: 'only open annotations can be converted to an action item' }, 400);
    const cap = previews.getCapture(ann.captureId);
    const coords = ann.xPercent == null ? 'general note' : `${ann.xPercent}%, ${ann.yPercent}%`;
    const detail = `Preview screenshot: ${cap?.url ?? 'unknown'}\nSeverity: ${ann.severity}\nLocation: ${coords}\n\n${ann.comment}`.slice(0, 4000);
    try {
      const actionItem = actionCenter.create({ projectId: ann.projectId, title: `Review preview note: ${ann.comment.slice(0, 120)}`, kind: 'review', detail, requestedBy: 'preview_annotation', options: ['fix', 'dismiss'] });
      const annotation = previews.linkCaptureAnnotationAction(ann.id, actionItem.id);
      return c.json({ annotation, actionItem }, 201);
    } catch (error) { return productError(c, error); }
  });
}
