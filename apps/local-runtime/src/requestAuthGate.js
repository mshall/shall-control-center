// =========================================================================
// APPJS-EXTRACTION-5 — central request authorization gate.
//
// Moved verbatim from app.js: authGateAuthorizeRequest (1,429 lines at
// e9bf83cc). createRequestAuthGate(deps) returns { authorizeRequest };
// app.js creates one instance at the original definition point and calls it
// at the original central app.use('*') auth middleware point.
//
// The gate runs after the session has been resolved. Unknown / not-yet-
// wired routes fail closed for every non-owner; read vs write branches,
// resource authorization, owner-only families, plugin-callback binding
// exceptions and the legacy owner fallthrough are the original policy
// block unchanged.
//
// Dependencies (the 25 outer identifiers of the moved block):
//   PrincipalAuthorizationError, authGateDeny, authIsInstanceOwner,
//   authorizeProjectGraphGate, authorizeProjectHealthGate,
//   authzApprovalTargetRequire, authzBacklogRequire, authzErrorResponse,
//   authzOrganizationIds, authzRequestProjectId, authzRequire,
//   authzRequireTenantCost, authzTenantCostAllowed, db, memoryRowIsRevoked,
//   modelEvolutionReviewAccessForRequest, ownerIdForRequest, principalAuthz,
//   templateHasVerifiedOwnership, templateManageableBySession,
//   templateRowOwnership, templateVisibleToSession.
//
// pluginConnectionAttempts / pluginConnectionStateHash / pluginConnectionNowMs
// are declared later in createApp (plugin-connection state). app.js passes
// them as getter properties, and authorizeRequest reads them from deps at
// request time, preserving the original closure semantics (never a stale or
// TDZ snapshot captured at construction). No imports; no other state.
// =========================================================================

export function createRequestAuthGate(deps) {
  const {
    PrincipalAuthorizationError,
    authGateDeny,
    authIsInstanceOwner,
    authorizeProjectGraphGate,
    authorizeProjectHealthGate,
    authzApprovalTargetRequire,
    authzBacklogRequire,
    authzErrorResponse,
    authzOrganizationIds,
    authzRequestProjectId,
    authzRequire,
    authzRequireTenantCost,
    authzTenantCostAllowed,
    db,
    memoryRowIsRevoked,
    modelEvolutionReviewAccessForRequest,
    ownerIdForRequest,
    principalAuthz,
    templateHasVerifiedOwnership,
    templateManageableBySession,
    templateRowOwnership,
    templateVisibleToSession,
  } = deps;

  // Per-request authorization after the session has been resolved. Unknown /
  // not-yet-wired routes fail closed for every principal except the DB instance
  // owner (who keeps the legacy single-owner behaviour). This is deliberately
  // default-deny: a newly added route can never silently inherit bootstrap.owner.
  const authorizeRequest = async (c, ctx) => {
    const { pluginConnectionAttempts, pluginConnectionStateHash, pluginConnectionNowMs } = deps;
    const method = c.req.method.toUpperCase();
    const path = c.req.path;
    const read = method === 'GET' || method === 'HEAD';
    const decode = (value) => { try { return decodeURIComponent(value); } catch { return value; } };

    // Offline catalog metadata is static and shared by every signed-in
    // principal; it contains no owner rows. All other plugin/update routes stay
    // instance-owner-only (legacy fallthrough below) because their tables carry
    // no account/workspace ownership column.
    if (read && path === '/api/v1/plugins/catalog') return null;

    // ---- emergency controls ------------------------------------------------
    // A live session is required by the gate; EmergencyControlService then
    // re-authorizes the stop's own scope/principal on every read and mutation
    // (account/workspace/project/agent/task). It must not fall through to the
    // instance-owner-only default deny, or authorized non-owner members could
    // never stop their own task or workspace.
    if (path === '/api/v1/emergency' || path.startsWith('/api/v1/emergency/')) return null; if (path === '/api/v1/workspace-tree' || path.startsWith('/api/v1/workspace-tree/')) { if (authIsInstanceOwner(ctx)) return null; return authGateDeny(c, 403, 'authz/route-not-wired', 'workspace tree is restricted to the instance owner'); } // emergency; workspace-tree: owner-only, and the store still authorizes every read/write (foreign scope 404)

    // ---- V7 D3 mobile remote control (owner-managed desktop API) -------------
    // Every route here is strictly instance-owner-only: pairing issuance,
    // credential revocation, command inspection/acknowledgement and the host
    // bridge. Paired mobile credentials are NOT owner session cookies and are
    // never accepted by this owner gate (a mobile request is not mounted in
    // this slice). Signed-out callers already received 401 from the session
    // gate; a different signed-in account gets 403 here.
    if (path === '/api/v1/remote-control' || path.startsWith('/api/v1/remote-control/')) {
      if (authIsInstanceOwner(ctx)) return null;
      return authGateDeny(c, 403, 'authz/forbidden', 'remote control is restricted to the instance owner');
    }

    // ---- V10 H01/H06 read-only local help (SW-324) --------------------------
    // Static documentation bundled from the repo docs/help source only: no
    // workspace rows, no writes, no action execution. Every help route is
    // instance-owner-only and GET/HEAD-only; signed-out callers already got
    // 401 from the session gate above, and a different signed-in account gets
    // 403 here for the whole /api/v1/help prefix. Non-read methods fail closed.
    if (path === '/api/v1/help' || path.startsWith('/api/v1/help/')) {
      if (read && authIsInstanceOwner(ctx)) return null;
      return authGateDeny(c, 403, 'authz/forbidden', 'help is read-only and restricted to the instance owner');
    }

    // ---- V7.1 P0-10 G1 release provenance (owner-only, read-only) -----------
    // GET/HEAD only (the route module answers 405 for any other method). The
    // response is derived server-side; no request-supplied path or identity is
    // consulted. Signed-out callers already got 401 from the session gate.
    if (path === '/api/v1/v7/release/provenance') {
      if (authIsInstanceOwner(ctx)) return null;
      return authGateDeny(c, 403, 'authz/route-not-wired', 'release provenance is restricted to the instance owner');
    }

    // ---- W787 Local CI evidence / policy (owner-only) ---------------------
    if (path === '/api/v1/v7/local-ci' || path.startsWith('/api/v1/v7/local-ci/')) {
      if (authIsInstanceOwner(ctx)) return null;
      return authGateDeny(c, 403, 'authz/route-not-wired', 'Local CI evidence and merge policy are restricted to the instance owner');
    }

    // ---- P0-GLOBAL-SWARM-ADMISSION W794 (owner-only; 401 at gate, 403 here) ----
    if (path === '/api/v1/v7/swarm/admission' || path.startsWith('/api/v1/v7/swarm/admission/')) {
      if (authIsInstanceOwner(ctx)) return null;
      return authGateDeny(c, 403, 'authz/route-not-wired', 'global swarm admission is restricted to the instance owner');
    }

    // ---- V6.4 §9 U04 capture consent (explicit Finder/screenshot preview) ---
    // Every route stays behind the w67 session gate. Handlers re-authorize the
    // verified principal against w58 on the preview's own workspace (write for
    // preview/consent/state changes, read for lookups) and scope list/audit to
    // previews this account created. Do not fall through to the instance-owner
    // default deny, or an explicitly shared workspace member could never preview.
    if (path === '/api/v1/capture' || path.startsWith('/api/v1/capture/')) return null; if (path === '/api/v1/marketplace' || path.startsWith('/api/v1/marketplace/')) return null; // V8 marketplace: handlers re-derive actor + per-resource visibility from the verified session (never query/body)

    // ---- V5 Managed Preview / Computer Use (explicit owner-only) -----------
    // Preview sessions expose browser control, screenshot capture and review
    // annotations. They are instance-owner-only: preview rows carry no account
    // ownership column and the runtime has no authenticated agent principal,
    // so every signed-in non-owner is refused HERE instead of relying on the
    // generic instance-owner fallthrough at the end of this function. Owner
    // sessions (local UI or remote through the same first-party session
    // cookie) keep working. Agent-labelled operations (actor !== 'owner') are
    // still checked per session by PreviewService.assertAgentCanOperate.
    // Signed-out callers were already refused 401 by the session gate above.
    if (path === '/api/v1/previews' || path.startsWith('/api/v1/previews/')) {
      if (ctx && ctx.kind === 'session' && authIsInstanceOwner(ctx)) return null;
      return authGateDeny(c, 403, 'authz/previews-owner-only',
        'managed previews and browser control are restricted to the instance owner');
    }

    // ---- V6.4 O03 repair preview/apply/audit -------------------------------
    // These routes observe profile directories and mutate allow-listed files;
    // they are strictly instance-owner-only. A signed-in non-owner is denied
    // here (signed-out requests already got 401 from the session gate).
    if (path === '/api/v1/repairs' || path.startsWith('/api/v1/repairs/')) {
      if (authIsInstanceOwner(ctx)) return null;
      return authGateDeny(c, 403, 'authz/route-not-wired',
        'repair controls are restricted to the instance owner');
    }

    // ---- workspaces ---------------------------------------------------------
    if (path === '/api/v1/workspaces') {
      if (read) {
        const orgId = c.req.query('organizationId');
        if (orgId && !authzOrganizationIds(ctx).includes(orgId)) {
          return authGateDeny(c, 404, 'authz/not-found', 'organization not found for this principal');
        }
        return null;
      }
      const body = await c.req.json().catch(() => null);
      if (body && typeof body === 'object' && !Array.isArray(body)
        && typeof body.organizationId === 'string' && body.organizationId.trim()
        && !authzOrganizationIds(ctx).includes(body.organizationId.trim())) {
        return authGateDeny(c, 404, 'authz/not-found', 'organization not found for this principal');
      }
      return null;
    }
    const workspaceMatch = /^\/api\/v1\/workspaces\/([^/]+)(?:\/([^/]+))?$/.exec(path);
    if (workspaceMatch) {
      const workspaceId = decode(workspaceMatch[1]);
      const sub = workspaceMatch[2] ?? '';
      const action = read ? 'read'
        : method === 'DELETE' ? 'delete'
          : (method === 'PATCH' || ['archive', 'restore', 'default'].includes(sub)) ? 'manage'
            : 'write';
      const denied = authzRequire(c, ctx, { type: 'workspace', id: workspaceId, action });
      if (denied) return denied;
      return null;
    }

    // ---- projects -----------------------------------------------------------
    if (path === '/api/v1/projects') {
      if (read) {
        const workspaceId = c.req.query('workspaceId');
        if (workspaceId) {
          const denied = authzRequire(c, ctx, { type: 'workspace', id: workspaceId, action: 'read' });
          if (denied) return denied;
        }
        return null;
      }
      const body = await c.req.json().catch(() => null);
      if (body && typeof body === 'object' && !Array.isArray(body)) {
        const queryWorkspaceId = c.req.query('workspaceId');
        const bodyWorkspaceId = typeof body.workspaceId === 'string' ? body.workspaceId.trim() : '';
        if (bodyWorkspaceId && queryWorkspaceId !== undefined && bodyWorkspaceId !== queryWorkspaceId) return null;
        const workspaceId = bodyWorkspaceId || (typeof queryWorkspaceId === 'string' ? queryWorkspaceId.trim() : '');
        if (workspaceId) {
          const denied = authzRequire(c, ctx, { type: 'workspace', id: workspaceId, action: 'write' });
          if (denied) return denied;
        }
        if (typeof body.organizationId === 'string' && body.organizationId.trim()
          && !authzOrganizationIds(ctx).includes(body.organizationId.trim())) {
          return authGateDeny(c, 404, 'authz/not-found', 'organization not found for this principal');
        }
      }
      return null;
    }
    const projectMatch = /^\/api\/v1\/projects\/([^/]+)(?:\/.*)?$/.exec(path);
    if (projectMatch) {
      const projectId = decode(projectMatch[1]);
      const action = read ? (path.endsWith('/context/export') ? 'export' : 'read')
        : (method === 'DELETE' ? 'delete' : 'write');
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action });
      if (denied) return denied;
      if (!read) {
        const body = await c.req.json().catch(() => null);
        if (body && typeof body === 'object' && !Array.isArray(body)) {
          if (typeof body.workspaceId === 'string' && body.workspaceId.trim()) {
            const workspaceDenied = authzRequire(c, ctx, { type: 'workspace', id: body.workspaceId.trim(), action: 'write' });
            if (workspaceDenied) return workspaceDenied;
          }
          if (typeof body.organizationId === 'string' && body.organizationId.trim()
            && !authzOrganizationIds(ctx).includes(body.organizationId.trim())) {
            return authGateDeny(c, 404, 'authz/not-found', 'organization not found for this principal');
          }
        }
      }
      return null;
    }

    // ---- conversations ------------------------------------------------------
    // V6.4 A06: conversations are a project child in the w58 parent chain. They
    // were previously left on the owner-only fallthrough, so a shared project
    // with write/execute could never create or edit its chats. List/create use
    // the explicit projectId (read/write on the parent project); by-id actions
    // use the conversation's own parent chain (delete only for the delete
    // action; every other mutation is a write). The handlers still enforce
    // that the conversation belongs to the explicit projectId they receive.
    if (path === '/api/v1/conversations') {
      if (read) {
        const projectId = c.req.query('projectId');
        if (projectId) {
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
          if (denied) return denied;
        }
        return null;
      }
      const body = await c.req.json().catch(() => null);
      if (body && typeof body === 'object' && !Array.isArray(body)) {
        if (typeof body.projectId === 'string' && body.projectId.trim()) {
          const denied = authzRequire(c, ctx, { type: 'project', id: body.projectId.trim(), action: 'write' });
          if (denied) return denied;
        }
      }
      return null;
    }
    const conversationMatch = /^\/api\/v1\/conversations\/([^/]+)(?:\/([^/]+))?$/.exec(path);
    if (conversationMatch) {
      const conversationId = decode(conversationMatch[1]);
      const sub = conversationMatch[2] ?? '';
      const action = read ? 'read' : (sub === 'delete' ? 'delete' : 'write');
      const denied = authzRequire(c, ctx, { type: 'conversation', id: conversationId, action });
      if (denied) return denied;
      return null;
    }

    // ---- prompts ------------------------------------------------------------
    if (path === '/api/v1/prompts') {
      if (read) {
        const projectId = c.req.query('projectId');
        if (projectId) {
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
          if (denied) return denied;
        }
        return null;
      }
      const body = await c.req.json().catch(() => null);
      if (body && typeof body === 'object' && !Array.isArray(body)) {
        if (typeof body.projectId === 'string' && body.projectId.trim()) {
          const denied = authzRequire(c, ctx, { type: 'project', id: body.projectId.trim(), action: 'write' });
          if (denied) return denied;
        }
        if (typeof body.goalId === 'string' && body.goalId.trim()) {
          const goalDenied = authzRequire(c, ctx, { type: 'goal', id: body.goalId.trim(), action: 'write' });
          if (goalDenied) return goalDenied;
        }
      }
      return null;
    }
    const promptMatch = /^\/api\/v1\/prompts\/([^/]+)(?:\/.*)?$/.exec(path);
    if (promptMatch) {
      const promptId = decode(promptMatch[1]);
      const action = read ? 'read' : (path.endsWith('/send-now') ? 'execute' : 'write');
      const denied = authzRequire(c, ctx, { type: 'prompt', id: promptId, action });
      if (denied) return denied;
      // Moving a prompt into a backlog must also authorize that backlog's
      // owning scope (a prompt write alone must not link to a hidden backlog).
      if (!read && /^\/api\/v1\/prompts\/[^/]+\/backlog$/.test(path)) {
        const body = await c.req.json().catch(() => null);
        const backlogId = body && typeof body === 'object' && typeof body.backlogId === 'string' ? body.backlogId.trim() : '';
        if (backlogId) {
          const backlogRow = db.prepare('SELECT * FROM backlogs WHERE id = ?').get(backlogId);
          const backlogDenied = authzBacklogRequire(c, ctx, backlogRow, 'write');
          if (backlogDenied) return backlogDenied;
        }
      }
      return null;
    }

    // ---- goals --------------------------------------------------------------
    if (path === '/api/v1/goals') {
      if (read) {
        const workspaceId = c.req.query('workspaceId');
        if (workspaceId) {
          const denied = authzRequire(c, ctx, { type: 'workspace', id: workspaceId, action: 'read' });
          if (denied) return denied;
        }
        const projectId = c.req.query('projectId');
        if (projectId) {
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
          if (denied) return denied;
        }
        return null;
      }
      const body = await c.req.json().catch(() => null);
      if (body && typeof body === 'object' && !Array.isArray(body)) {
        if (typeof body.projectId === 'string' && body.projectId.trim()) {
          const denied = authzRequire(c, ctx, { type: 'project', id: body.projectId.trim(), action: 'write' });
          if (denied) return denied;
        }
        if (typeof body.workspaceId === 'string' && body.workspaceId.trim()) {
          const denied = authzRequire(c, ctx, { type: 'workspace', id: body.workspaceId.trim(), action: 'write' });
          if (denied) return denied;
        }
      }
      return null;
    }
    const goalMatch = /^\/api\/v1\/goals\/([^/]+)(?:\/.*)?$/.exec(path);
    if (goalMatch) {
      const goalId = decode(goalMatch[1]);
      const action = read ? 'read'
        : (method === 'DELETE' || path.endsWith('/delete') ? 'delete' : 'write');
      const denied = authzRequire(c, ctx, { type: 'goal', id: goalId, action });
      if (denied) return denied;
      return null;
    }

    // ---- V6.6 B1 persistent schedules --------------------------------------
    // Schedules have no w58 resource type of their own: read access is derived
    // from the owning workspace/project. List/preview scope comes from the
    // explicit query/body ids; by-id routes resolve the persisted row and
    // authorize its project (or workspace) with read. Mutations are owner-only
    // in ScheduleService (fixed 403 schedules/owner-only; non-members keep 404).
    if (path === '/api/v1/schedules' || path === '/api/v1/schedules/preview') {
      const preview = path === '/api/v1/schedules/preview';
      if (read) {
        const workspaceId = c.req.query('workspaceId');
        if (workspaceId) {
          const denied = authzRequire(c, ctx, { type: 'workspace', id: workspaceId, action: 'read' });
          if (denied) return denied;
        }
        const projectId = c.req.query('projectId');
        if (projectId) {
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
          if (denied) return denied;
        }
        return null;
      }
      if (method === 'POST') {
        const body = await c.req.json().catch(() => null);
        if (body && typeof body === 'object' && !Array.isArray(body)) {
          const action = preview ? 'read' : 'write';
          if (typeof body.projectId === 'string' && body.projectId.trim()) {
            const denied = authzRequire(c, ctx, { type: 'project', id: body.projectId.trim(), action });
            if (denied) return denied;
          }
          if (typeof body.workspaceId === 'string' && body.workspaceId.trim()) {
            const denied = authzRequire(c, ctx, { type: 'workspace', id: body.workspaceId.trim(), action });
            if (denied) return denied;
          }
        }
        return null;
      }
    }
    const scheduleMatch = /^\/api\/v1\/schedules\/([^/]+)(?:\/([^/]+))?$/.exec(path);
    if (scheduleMatch) {
      const scheduleId = decode(scheduleMatch[1]);
      const sub = scheduleMatch[2] ?? '';
      const scheduleRow = db.prepare('SELECT id, workspace_id, project_id FROM schedules WHERE id = ?').get(scheduleId);
      if (!scheduleRow) return authGateDeny(c, 404, 'authz/not-found', 'schedule not found for this principal');
      // Route gate keeps the w58 action rule; an owner-only mutation is then re-checked in ScheduleService.
      const action = read ? 'read' : (method === 'DELETE' || sub === 'delete' ? 'delete' : 'write');
      const target = scheduleRow.project_id != null ? { type: 'project', id: scheduleRow.project_id, action } : { type: 'workspace', id: scheduleRow.workspace_id, action };
      const denied = authzRequire(c, ctx, target);
      if (denied) return (!read && principalAuthz.check(ctx, { ...target, action: 'read' }).allowed === true) ? authGateDeny(c, 403, 'schedules/owner-only', 'only the schedule owner may change this schedule', { details: { scheduleId } }) : denied;
      // A readable but non-writable non-owner gets the fixed 403 above; a writer is re-checked by
      // ScheduleService owner_user_id for update/pause/resume/skip/delete (run-now/approval-request already do).
      return null;
    }

    // ---- V6.4 A07 work-item execution --------------------------------------
    // POST /api/v1/execute/:workItemId runs a provider for one canonical work
    // item through ExecutionService (the direct dispatch path, not the prompt
    // scheduler). It was previously on the instance-owner-only fallthrough. A
    // shared account may dispatch a work item only when its verified session
    // holds the explicit `execute` action on the item's own workspace AND
    // project, and the item itself is in its execute set. The target hierarchy
    // is derived ONLY from the work_items row named in the path (never from
    // body.projectId, body.workspaceId or any actor/owner/role field);
    // assertExecutionTarget then re-checks workspace/project access and that
    // the project belongs to that workspace. The handler still requires an
    // explicit body.projectId and re-reads the item through workItemInProject,
    // so the body can confirm the target but cannot retarget another project.
    // Read, write and share alone never imply execute. Revocation/expiry are
    // observed on this very next request because w58 re-reads the share rows.
    const executeMatch = /^\/api\/v1\/execute\/([^/]+)$/.exec(path);
    if (method === 'POST' && executeMatch) {
      const workItemId = decode(executeMatch[1]);
      const workItem = db.prepare('SELECT id, project_id, deleted_at FROM work_items WHERE id = ?').get(workItemId);
      if (!workItem || workItem.deleted_at) {
        return authGateDeny(c, 404, 'authz/not-found', 'work item not found for this principal');
      }
      const itemProject = db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(workItem.project_id);
      if (!itemProject) return authGateDeny(c, 404, 'authz/not-found', 'work item not found for this principal');
      try {
        principalAuthz.assertExecutionTarget(ctx, {
          workspaceId: itemProject.workspace_id, projectId: itemProject.id, action: 'execute',
        });
      } catch (error) {
        // w58's anti-oracle rule answers 404 when the principal holds no
        // grant/role for the action. If the principal can already READ this
        // work item (a read or read+write share), an execute refusal is not an
        // existence oracle: answer the clearer 403. Unshared and cross-tenant
        // targets (not readable) keep the original 404.
        if (error instanceof PrincipalAuthorizationError && error.code === 'authz/not-found'
          && principalAuthz.check(ctx, { type: 'work_item', id: workItemId, action: 'read' }).allowed === true) {
          return authGateDeny(c, 403, 'authz/forbidden',
            'the shared execute action is required on the work item project and workspace',
            { details: { type: 'work_item', id: workItemId, action: 'execute' } });
        }
        return authzErrorResponse(c, error);
      }
      // A workspace/project share covers descendants, but authorizing the
      // concrete work item too keeps a future share-scope change fail-closed.
      const workItemDenied = authzRequire(c, ctx, { type: 'work_item', id: workItemId, action: 'execute' });
      if (workItemDenied) return workItemDenied;
      // The declared projectId (body or query; body wins when both are
      // present) may only repeat the item's real project. A missing projectId
      // is left to the handler's existing 400; a different value is an
      // explicit execution-target mismatch, not a retarget. workspaceId is
      // never an execution input (the workspace comes from the project row),
      // but a contradictory one is refused rather than silently ignored.
      const body = await c.req.json().catch(() => null);
      const bodyObject = body && typeof body === 'object' && !Array.isArray(body) ? body : null;
      const bodyProject = bodyObject && typeof bodyObject.projectId === 'string' ? bodyObject.projectId.trim() : '';
      const queryProject = typeof c.req.query('projectId') === 'string' ? c.req.query('projectId').trim() : '';
      const declaredProject = bodyProject || queryProject;
      if (declaredProject && declaredProject !== workItem.project_id) {
        return authGateDeny(c, 409, 'authz/execution-target-mismatch',
          'projectId does not match the work item project',
          { details: { projectId: declaredProject, workItemId } });
      }
      const declaredWorkspace = bodyObject && typeof bodyObject.workspaceId === 'string' ? bodyObject.workspaceId.trim() : '';
      if (declaredWorkspace && declaredWorkspace !== itemProject.workspace_id) {
        return authGateDeny(c, 409, 'authz/project-workspace-mismatch',
          'workspaceId does not match the work item project workspace',
          { details: { workspaceId: declaredWorkspace, projectId: itemProject.id } });
      }
      return null;
    }

    // ---- V6.4 §5 explicit resource shares ----------------------------------
    // Signed-out requests have already been rejected with 401 by the session
    // gate above. The handlers derive the actor only from this verified session
    // context and authorize each share operation against the named resource
    // with w58's `share` action (via ResourceShareService's authorizeShare
    // hook). Returning null here keeps these routes reachable for any signed-in
    // principal so that check — not the instance-owner-only fallthrough — runs.
    if (read && (path === '/api/v1/shares' || path === '/api/v1/shares/mine' || path === '/api/v1/shares/audit')) return null;
    if (method === 'POST' && (path === '/api/v1/shares' || /^\/api\/v1\/shares\/[^/]+\/revoke$/.test(path))) return null;

    // ---- V6.4 A05: artifacts + attachment files ----------------------------
    if (path === '/api/v1/artifacts') {
      if (read) {
        const projectId = c.req.query('projectId');
        if (projectId) {
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
          if (denied) return denied;
        }
        const promptId = c.req.query('promptId');
        if (promptId) {
          const denied = authzRequire(c, ctx, { type: 'prompt', id: promptId, action: 'read' });
          if (denied) return denied;
        }
        return null;
      }
      if (method === 'POST') {
        const body = await c.req.json().catch(() => null);
        const bodyObject = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
        const projectId = typeof bodyObject.projectId === 'string' ? bodyObject.projectId.trim() : '';
        const promptId = typeof bodyObject.promptId === 'string' ? bodyObject.promptId.trim() : '';
        if (!projectId && !promptId) {
          return authGateDeny(c, 403, 'authz/unscoped-resource', 'artifact requires an authorized projectId or promptId parent');
        }
        if (projectId) {
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'write' });
          if (denied) return denied;
        }
        if (promptId) {
          const denied = authzRequire(c, ctx, { type: 'prompt', id: promptId, action: 'write' });
          if (denied) return denied;
        }
        if (projectId && promptId) {
          const prompt = db.prepare('SELECT project_id FROM prompt_runs WHERE id = ?').get(promptId);
          if (prompt && prompt.project_id !== projectId) {
            return authGateDeny(c, 409, 'authz/inconsistent-parent', 'artifact projectId and promptId parents disagree');
          }
        }
        return null;
      }
    }
    const artifactMatch = /^\/api\/v1\/artifacts\/([^/]+)(?:\/([^/]+))?$/.exec(path);
    if (artifactMatch) {
      const artifactId = decode(artifactMatch[1]);
      const sub = artifactMatch[2] ?? '';
      const action = read ? (sub === 'download' ? 'export' : 'read') : (method === 'DELETE' ? 'delete' : 'write');
      const denied = authzRequire(c, ctx, { type: 'artifact', id: artifactId, action });
      if (denied) return denied;
      return null;
    }
    if (path === '/api/v1/attachments' && method === 'POST') {
      // The projectId is a multipart/form field, so the handler parses the body
      // and runs the same w58 project-write check before writing bytes.
      return null;
    }
    const attachmentFileMatch = /^\/api\/v1\/attachments\/([^/]+)\/file$/.exec(path);
    if (read && attachmentFileMatch) {
      const attachmentId = decode(attachmentFileMatch[1]);
      const attachment = db.prepare('SELECT project_id FROM attachments WHERE id = ?').get(attachmentId);
      if (!attachment) {
        return authGateDeny(c, 404, 'authz/not-found', 'attachment not found for this principal',
          { details: { type: 'attachment', id: attachmentId } });
      }
      const denied = authzRequire(c, ctx, { type: 'project', id: attachment.project_id, action: 'read' });
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A05: game projects (and their asset/build children) ----------
    if (path === '/api/v1/game-studio/games') {
      if (read) {
        const projectId = c.req.query('projectId');
        if (projectId) {
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
          if (denied) return denied;
        }
        return null;
      }
      if (method === 'POST') {
        const body = await c.req.json().catch(() => null);
        const projectId = body && typeof body === 'object' && !Array.isArray(body) && typeof body.projectId === 'string'
          ? body.projectId.trim() : '';
        if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for a game project');
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'write' });
        if (denied) return denied;
        return null;
      }
    }
    const gameMatch = /^\/api\/v1\/game-studio\/games\/([^/]+)(?:\/(.*))?$/.exec(path);
    if (gameMatch) {
      const gameId = decode(gameMatch[1]);
      const tail = gameMatch[2] ?? '';
      let action = 'read';
      if (!read) {
        if (tail === 'godot-export' || tail === 'godot-macos-export') action = 'export';
        else if (tail === 'budget' || tail === 'cost-checks') action = 'cost';
        else if (/^gdd\/[^/]+\/approve$/.test(tail)) action = 'approve';
        else action = 'write';
      } else if (tail === 'budget' || tail === 'cost-events') action = 'cost';
      const denied = authzRequire(c, ctx, { type: 'game', id: gameId, action });
      if (denied) return denied;
      return null;
    }
    const gameAssetMatch = /^\/api\/v1\/game-studio\/assets\/([^/]+)(?:\/([^/]+))?$/.exec(path);
    if (gameAssetMatch) {
      const assetId = decode(gameAssetMatch[1]);
      const sub = gameAssetMatch[2] ?? '';
      const asset = db.prepare('SELECT game_id FROM game_creative_assets WHERE id = ?').get(assetId);
      if (!asset) {
        return authGateDeny(c, 404, 'authz/not-found', 'game asset not found for this principal',
          { details: { type: 'game-asset', id: assetId } });
      }
      const action = read ? 'read' : (sub === 'approve' ? 'approve' : 'write');
      const denied = authzRequire(c, ctx, { type: 'game', id: asset.game_id, action });
      if (denied) return denied;
      return null;
    }
    const gameBuildMatch = /^\/api\/v1\/game-studio\/builds\/([^/]+)(?:\/([^/]+))?$/.exec(path);
    if (gameBuildMatch) {
      const buildId = decode(gameBuildMatch[1]);
      const sub = gameBuildMatch[2] ?? '';
      const build = db.prepare('SELECT game_id FROM game_build_jobs WHERE id = ?').get(buildId);
      if (!build) {
        return authGateDeny(c, 404, 'authz/not-found', 'game build not found for this principal',
          { details: { type: 'game-build', id: buildId } });
      }
      const action = read ? 'read' : (sub === 'run' ? 'execute' : 'write');
      const denied = authzRequire(c, ctx, { type: 'game', id: build.game_id, action });
      if (denied) return denied;
      return null;
    }
    // Exported Godot Web scaffold files are game-scoped static data.
    const godotWebMatch = /^\/godot-web\/([^/]+)\/[^/]+$/.exec(path);
    if (read && godotWebMatch) {
      const denied = authzRequire(c, ctx, { type: 'game', id: decode(godotWebMatch[1]), action: 'read' });
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A05: approvals ------------------------------------------------
    if (path === '/api/v1/approvals') {
      if (read) return null; // the handler filters by readable approval ids
      if (method === 'POST') {
        const body = await c.req.json().catch(() => null);
        const bodyObject = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
        const denied = authzApprovalTargetRequire(c, ctx, bodyObject.scope, bodyObject.scopeId, 'write');
        if (denied) return denied;
        return null;
      }
    }
    const approvalDecideMatch = /^\/api\/v1\/approvals\/([^/]+)\/decide$/.exec(path);
    if (method === 'POST' && approvalDecideMatch) {
      const denied = authzRequire(c, ctx, { type: 'approval', id: decode(approvalDecideMatch[1]), action: 'approve' });
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A05: queue / backlog views ------------------------------------
    if (path === '/api/v1/backlogs') {
      if (read) return null; // the handler filters by accessible backlog scope and recomputes counts
      if (method === 'POST') {
        const body = await c.req.json().catch(() => null);
        const bodyObject = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
        const row = { scope_type: bodyObject.scopeType ?? 'workspace', scope_id: bodyObject.scopeId ?? null };
        const denied = authzBacklogRequire(c, ctx, row, 'write');
        if (denied) return denied;
        return null;
      }
    }
    if (method === 'POST' && path === '/api/v1/backlogs/reorder') {
      const body = await c.req.json().catch(() => null);
      const ids = body && Array.isArray(body.ids) ? body.ids : [];
      for (const raw of ids) {
        if (typeof raw !== 'string') continue;
        const row = db.prepare('SELECT * FROM backlogs WHERE id = ?').get(raw);
        const denied = authzBacklogRequire(c, ctx, row, 'write');
        if (denied) return denied;
      }
      return null;
    }
    const backlogMatch = /^\/api\/v1\/backlogs\/([^/]+)(?:\/(archive|restore))?$/.exec(path);
    if (backlogMatch) {
      const backlogId = decode(backlogMatch[1]);
      const row = db.prepare('SELECT * FROM backlogs WHERE id = ?').get(backlogId);
      const action = read ? 'read' : (method === 'DELETE' ? 'delete' : 'write');
      const denied = authzBacklogRequire(c, ctx, row, action);
      if (denied) return denied;
      return null;
    }
    if (read && path === '/api/v1/backlog/items') {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
        if (denied) return denied;
      }
      const backlogId = c.req.query('backlogId');
      if (backlogId) {
        const row = db.prepare('SELECT * FROM backlogs WHERE id = ?').get(backlogId);
        const denied = authzBacklogRequire(c, ctx, row, 'read');
        if (denied) return denied;
      }
      return null;
    }
    // Read-only work-item board / waiting / history views (the queue read model
    // for work items). They all require an explicit projectId and are scoped to
    // that project; mutations stay on the existing route fallthrough.
    const flowReadMatch = /^\/api\/v1\/flow\/(?:board|board-full|waiting|[^/]+(?:\/(?:history|dod|team|routing))?)$/.exec(path);
    if (read && flowReadMatch) {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
        if (denied) return denied;
      }
      return null;
    }

    // ---- V6.4 A05: search (knowledge + context-graph) -----------------------
    if (read && (path === '/api/v1/knowledge/search' || path === '/api/v1/context-graph/search')) {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
        if (denied) return denied;
      }
      return null;
    }

    // ---- V6.4 A05: costs / exports -----------------------------------------
    // game budget/cost routes are mapped to w58's `cost` action above (org_owner
    // only by role matrix; org_admin does not get it). Named export routes are
    // mapped to the `export` action on their actual owning resource.
    if (read && path === '/api/v1/knowledge/export') {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'export' });
        if (denied) return denied;
      }
      return null;
    }
    const handoffExportMatch = /^\/api\/v1\/handoffs\/([^/]+)\/export$/.exec(path);
    if (read && handoffExportMatch) {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'export' });
        if (denied) return denied;
      }
      return null;
    }
    const specExportMatch = /^\/api\/v1\/specs\/([^/]+)\/export$/.exec(path);
    if (read && specExportMatch) {
      const spec = db.prepare('SELECT project_id FROM specifications WHERE id = ?').get(decode(specExportMatch[1]));
      if (!spec) return authGateDeny(c, 404, 'authz/not-found', 'specification not found for this principal');
      const denied = authzRequire(c, ctx, { type: 'project', id: spec.project_id, action: 'export' });
      if (denied) return denied;
      return null;
    }
    const designExportMatch = /^\/api\/v1\/design\/systems\/([^/]+)\/tokens\/export$/.exec(path);
    if (read && designExportMatch) {
      const system = db.prepare('SELECT project_id FROM design_systems WHERE id = ?').get(decode(designExportMatch[1]));
      if (!system) return authGateDeny(c, 404, 'authz/not-found', 'design system not found for this principal');
      const denied = authzRequire(c, ctx, { type: 'project', id: system.project_id, action: 'export' });
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A05: devices (user-owned only) --------------------------------
    // The list handler returns only devices owned by the session user, filtered
    // by w58's readable device ids. Pairing/enrollment bind to that same user
    // (ownerIdForRequest) and carry no cross-account rows. Per-device actions
    // require the `write` action on the device (owner only by w58's rule; an
    // org owner/admin is never granted another user's device).
    if (path === '/api/v1/devices' && read) return null;
    if (method === 'POST' && (path === '/api/v1/devices/pairing' || path === '/api/v1/devices/enroll')) return null;
    const deviceActionMatch = /^\/api\/v1\/devices\/([^/]+)\/(heartbeat|revoke)$/.exec(path);
    if (method === 'POST' && deviceActionMatch) {
      const denied = authzRequire(c, ctx, { type: 'device', id: decode(deviceActionMatch[1]), action: 'write' });
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A05: audit / events --------------------------------------------
    // Read-only event stream of a session handoff: the handoff_packages row
    // owns project_id, so reading its event trail requires project read.
    const handoffEventsMatch = /^\/api\/v1\/context-handoffs\/([^/]+)\/events$/.exec(path);
    if (read && handoffEventsMatch) {
      const handoff = db.prepare('SELECT project_id FROM handoff_packages WHERE id = ?').get(decode(handoffEventsMatch[1]));
      if (!handoff) return authGateDeny(c, 404, 'authz/not-found', 'handoff not found for this principal');
      const denied = authzRequire(c, ctx, { type: 'project', id: handoff.project_id, action: 'read' });
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A05 follow-up: knowledge routes --------------------------------
    // Categories are static metadata; every other knowledge write/read names an
    // explicit project in body/query (search/export were wired in w104 above).
    if (read && path === '/api/v1/knowledge/categories') return null;
    if (path === '/api/v1/knowledge' || path.startsWith('/api/v1/knowledge/')) {
      if (read) {
        const projectId = c.req.query('projectId');
        if (projectId) {
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
          if (denied) return denied;
        }
        return null;
      }
      const body = await c.req.json().catch(() => null);
      const projectId = authzRequestProjectId(c, body);
      if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for a knowledge mutation');
      const action = path.endsWith('/delete') || path === '/api/v1/knowledge/retention/apply' ? 'delete' : 'write';
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action });
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A05 follow-up: flow / collaboration mutations -------------------
    // Every flow mutation names an explicit projectId (body preferred, query
    // fallback) and the handler then requires the work item to belong to that
    // project. Soft delete needs the delete action; every other mutation is
    // write. A read-only share or a read-only role never reaches these.
    const flowMutationMatch = /^\/api\/v1\/flow\/([^/]+)\/(route-role|transition|assign|route|delete|restore|decompose)$/.exec(path);
    if (!read && flowMutationMatch) {
      const body = await c.req.json().catch(() => null);
      const projectId = authzRequestProjectId(c, body);
      if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for a flow mutation');
      const action = flowMutationMatch[2] === 'delete' ? 'delete' : 'write';
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action });
      if (denied) return denied;
      return null;
    }
    if (read && /^\/api\/v1\/flow\/[^/]+\/timeline$/.test(path)) {
      const projectId = c.req.query('projectId');
      if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for a flow timeline');
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
      if (denied) return denied;
      return null;
    }
    if (path === '/api/v1/collab/events' || path === '/api/v1/collab/feed') {
      if (read) {
        const projectId = c.req.query('projectId');
        if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for the collaboration feed');
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
        if (denied) return denied;
        return null;
      }
      const body = await c.req.json().catch(() => null);
      const projectId = authzRequestProjectId(c, body);
      if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for a collaboration event');
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'write' });
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A05 follow-up: smart specs --------------------------------------
    if (path === '/api/v1/specs' || path.startsWith('/api/v1/specs/')) {
      if (read) {
        const projectId = c.req.query('projectId');
        if (projectId) {
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
          if (denied) return denied;
          return null;
        }
        if (path === '/api/v1/specs') return null; // handler merges readable projects for a session
        const specIdMatch = /^\/api\/v1\/specs\/([^/]+)/.exec(path);
        if (specIdMatch) {
          const spec = db.prepare('SELECT project_id FROM specifications WHERE id = ?').get(decode(specIdMatch[1]));
          if (!spec) return authGateDeny(c, 404, 'authz/not-found', 'specification not found for this principal');
          const denied = authzRequire(c, ctx, { type: 'project', id: spec.project_id, action: 'read' });
          if (denied) return denied;
          return null;
        }
      } else if (path === '/api/v1/specs') {
        const body = await c.req.json().catch(() => null);
        const projectId = authzRequestProjectId(c, body);
        if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for a specification');
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'write' });
        if (denied) return denied;
        return null;
      } else {
        const specMutationMatch = /^\/api\/v1\/specs\/([^/]+)(?:\/(transition|mission))?$/.exec(path);
        if (specMutationMatch) {
          const spec = db.prepare('SELECT project_id FROM specifications WHERE id = ?').get(decode(specMutationMatch[1]));
          if (!spec) return authGateDeny(c, 404, 'authz/not-found', 'specification not found for this principal');
          const body = await c.req.json().catch(() => null);
          // APPROVE is a distinct w58 authority for a session principal: it
          // needs `approve` on the row's own project (the roles/actions matrix
          // lives in AUTHZ_ROLE_ACTIONS, so org_admin and approver roles pass
          // while an engineer or a read/write-only share does not). Every
          // other transition keeps project `write`. The instance owner keeps
          // the legacy path (project `write` + the `owner` actor sentinel).
          const approving = specMutationMatch[2] === 'transition'
            && body && typeof body === 'object' && !Array.isArray(body) && body.to === 'APPROVE'
            && !authIsInstanceOwner(ctx);
          const denied = authzRequire(c, ctx, { type: 'project', id: spec.project_id, action: approving ? 'approve' : 'write' });
          if (denied) return denied;
          return null;
        }
      }
    }

    // ---- V6.4 A05 follow-up: design studio ------------------------------------
    if (path === '/api/v1/design/systems' || path.startsWith('/api/v1/design/')) {
      if (path === '/api/v1/design/systems') {
        if (read) {
          const projectId = c.req.query('projectId');
          if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for design systems');
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
          if (denied) return denied;
          return null;
        }
        const body = await c.req.json().catch(() => null);
        const projectId = authzRequestProjectId(c, body);
        if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for a design system');
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: method === 'DELETE' ? 'delete' : 'write' });
        if (denied) return denied;
        return null;
      }
      const componentMatch = /^\/api\/v1\/design\/components\/([^/]+)\/update$/.exec(path);
      if (componentMatch) {
        const row = db.prepare(`SELECT s.project_id AS project_id FROM design_components c
          JOIN design_systems s ON s.id = c.system_id WHERE c.id = ?`).get(decode(componentMatch[1]));
        if (!row) return authGateDeny(c, 404, 'authz/not-found', 'design component not found for this principal');
        const denied = authzRequire(c, ctx, { type: 'project', id: row.project_id, action: read ? 'read' : 'write' });
        if (denied) return denied;
        return null;
      }
      const annotationMatch = /^\/api\/v1\/design\/annotations\/([^/]+)\/status$/.exec(path);
      if (annotationMatch) {
        const row = db.prepare('SELECT project_id FROM design_annotations WHERE id = ?').get(decode(annotationMatch[1]));
        if (!row) return authGateDeny(c, 404, 'authz/not-found', 'design annotation not found for this principal');
        const denied = authzRequire(c, ctx, { type: 'project', id: row.project_id, action: read ? 'read' : 'write' });
        if (denied) return denied;
        return null;
      }
      const designSystemMatch = /^\/api\/v1\/design\/systems\/([^/]+)(?:\/(.*))?$/.exec(path);
      if (designSystemMatch) {
        const tail = designSystemMatch[2] ?? '';
        const system = db.prepare('SELECT project_id FROM design_systems WHERE id = ?').get(decode(designSystemMatch[1]));
        if (!system) return authGateDeny(c, 404, 'authz/not-found', 'design system not found for this principal');
        if (read) {
          if (tail === 'tokens/diff') {
            const against = c.req.query('against');
            if (!against) return null; // handler answers 400
            const other = db.prepare('SELECT project_id FROM design_systems WHERE id = ?').get(against);
            if (!other) return authGateDeny(c, 404, 'authz/not-found', 'design system not found for this principal');
            let denied = authzRequire(c, ctx, { type: 'project', id: system.project_id, action: 'read' });
            if (denied) return denied;
            denied = authzRequire(c, ctx, { type: 'project', id: other.project_id, action: 'read' });
            if (denied) return denied;
            return null;
          }
          const action = tail === 'tokens/export' ? 'export' : 'read';
          const denied = authzRequire(c, ctx, { type: 'project', id: system.project_id, action });
          if (denied) return denied;
          return null;
        }
        const action = tail === 'approve' ? 'approve' : (method === 'DELETE' ? 'delete' : 'write');
        const denied = authzRequire(c, ctx, { type: 'project', id: system.project_id, action });
        if (denied) return denied;
        return null;
      }
    }

    // ---- V6.4 A05 follow-up: agent handoffs (agent_handoffs.project_id) -------
    if (path === '/api/v1/handoffs') {
      if (read) {
        const projectId = c.req.query('projectId');
        if (projectId) {
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
          if (denied) return denied;
        }
        return null;
      }
      const body = await c.req.json().catch(() => null);
      const projectId = authzRequestProjectId(c, body);
      if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for a handoff');
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'write' });
      if (denied) return denied;
      return null;
    }
    if (path === '/api/v1/handoffs/summary') {
      const projectId = c.req.query('projectId');
      if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for a handoff summary');
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
      if (denied) return denied;
      return null;
    }
    const agentHandoffMatch = /^\/api\/v1\/handoffs\/([^/]+)(?:\/(import|cancel|open))?$/.exec(path);
    if (agentHandoffMatch) {
      const row = db.prepare('SELECT project_id FROM agent_handoffs WHERE id = ?').get(decode(agentHandoffMatch[1]));
      if (!row) return authGateDeny(c, 404, 'authz/not-found', 'handoff not found for this principal');
      const action = read ? 'read' : 'write';
      const denied = authzRequire(c, ctx, { type: 'project', id: row.project_id, action });
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A05 follow-up: session handoff packages -------------------------
    if (path === '/api/v1/context-handoffs') {
      if (read) {
        const projectId = c.req.query('projectId');
        if (projectId) {
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
          if (denied) return denied;
        }
        return null; // handler filters/merges readable projects for a session
      }
      const body = await c.req.json().catch(() => null);
      const projectId = authzRequestProjectId(c, body);
      if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for a context handoff');
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'write' });
      if (denied) return denied;
      return null;
    }
    const contextHandoffMatch = /^\/api\/v1\/context-handoffs\/([^/]+)(?:\/(claim|revoke|verify))?$/.exec(path);
    if (contextHandoffMatch) {
      const packageRow = db.prepare('SELECT project_id FROM handoff_packages WHERE id = ?').get(decode(contextHandoffMatch[1]));
      if (!packageRow) return authGateDeny(c, 404, 'authz/not-found', 'handoff not found for this principal');
      const denied = authzRequire(c, ctx, {
        type: 'project', id: packageRow.project_id, action: read ? 'read' : 'write',
      });
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A05 template ownership (migration 0066) --------------------------
    // Built-in templates stay shared static guidance for every signed-in
    // session (mutation of a built-in template stays instance-owner-only). A
    // custom template is visible/manageable by the verified account that created
    // it (account_id) and by an active same-tenant org_owner / org_admin; legacy
    // NULL-ownership rows stay instance-owner-only. Explicit project/workspace
    // read or write shares never grant access here.
    if (read && path === '/api/v1/templates') return null; // handler filters the catalogue for the session
    if (!read && (path === '/api/v1/templates' || path === '/api/v1/templates/import')) return null; // live session creates its own row
    const templateReadMatch = read
      ? /^\/api\/v1\/templates\/([^/]+)(?:\/(?:preview|export|scaffold|scaffold\/export))?$/.exec(path)
      : null;
    const templateMutateMatch = !read
      ? /^\/api\/v1\/templates\/([^/]+)\/(versions|duplicate|instantiate)$/.exec(path)
      : null;
    if (templateReadMatch || templateMutateMatch) {
      const match = templateReadMatch ?? templateMutateMatch;
      const template = templateRowOwnership(decode(match[1]));
      if (!template) {
        // The instance owner keeps its old handler-produced 404; every other
        // session gets the same authz/not-found answer as any unknown id.
        if (authIsInstanceOwner(ctx)) return null;
        return authGateDeny(c, 404, 'authz/not-found', 'template not found for this principal');
      }
      const allowed = templateReadMatch
        ? templateVisibleToSession(ctx, template)
        : templateManageableBySession(ctx, template);
      if (!allowed) {
        if (templateMutateMatch && Number(template.builtin) === 1) {
          return authGateDeny(c, 403, 'authz/forbidden', 'built-in template mutations are restricted to the instance owner');
        }
        // A legacy NULL-ownership row has no tenant to compare: hide it from
        // every non-owner session (no existence oracle), like a foreign row.
        const hidden = !templateHasVerifiedOwnership(template)
          || template.tenant_id !== ctx.principal.tenantId;
        return hidden
          ? authGateDeny(c, 404, 'authz/not-found', 'template not found for this principal')
          : authGateDeny(c, 403, 'authz/forbidden', 'this custom template belongs to its creator account');
      }
      if (templateMutateMatch && match[2] === 'instantiate') {
        // Instantiating creates a project in the explicit target workspace, so
        // the same w58 workspace write action the project-create route needs is
        // checked here before the handler resolves the workspace.
        const body = await c.req.json().catch(() => null);
        const bodyWorkspaceId = body && typeof body === 'object' && !Array.isArray(body)
          && typeof body.workspaceId === 'string' ? body.workspaceId.trim() : '';
        const queryWorkspaceId = typeof c.req.query('workspaceId') === 'string'
          ? c.req.query('workspaceId').trim() : '';
        const workspaceId = bodyWorkspaceId || queryWorkspaceId;
        if (workspaceId) {
          const denied = authzRequire(c, ctx, { type: 'workspace', id: workspaceId, action: 'write' });
          if (denied) return denied;
        }
      }
      return null;
    }

    // ---- V6.4 A05 follow-up: outcome economics --------------------------------
    // Explicit projectId keeps the project predicate in SQL before the
    // service's LIMIT 1000. An unscoped (cross-project) list is scoped to rows
    // attributed to the caller's own session actor (created_by = the verified
    // user id, or the legacy 'owner' sentinel for the instance owner) in SQL
    // BEFORE LIMIT 1000. Cost-bearing reads/writes need the w58 `cost` action,
    // which is org_owner-only by role and never granted by a read/write share;
    // an unscoped usage list additionally needs a tenant cost authority.
    if (path === '/api/v1/outcome-economics/outcomes' || path === '/api/v1/outcome-economics/usage') {
      const usage = path.endsWith('/usage');
      if (read) {
        const projectId = c.req.query('projectId');
        if (projectId) {
          const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: usage ? 'cost' : 'read' });
          if (denied) return denied;
          return null;
        }
        if (usage && !authzTenantCostAllowed(ctx)) {
          return authGateDeny(c, 403, 'authz/forbidden',
            'unscoped usage requires the cost authority for an organization in this tenant');
        }
        return null; // handler filters by the session actor's own created_by
      } else {
        const body = await c.req.json().catch(() => null);
        const projectId = authzRequestProjectId(c, body);
        if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for an outcome-economics record');
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: usage ? 'cost' : 'write' });
        if (denied) return denied;
        return null;
      }
    }
    if (path === '/api/v1/outcome-economics/analytics' || path === '/api/v1/outcome-economics/joins') {
      const projectId = c.req.query('projectId');
      if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for outcome analytics');
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'cost' });
      if (denied) return denied;
      return null;
    }
    if (path === '/api/v1/outcome-economics/usage/capture') {
      const body = await c.req.json().catch(() => null);
      const projectId = authzRequestProjectId(c, body);
      if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for usage capture');
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'cost' });
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A05 follow-up: permissions read lists ---------------------------
    // Grants / revoke-all stay owner-only by design: Full Admin Access is an
    // owner-granted authority and w58 has no action that delegates granting it.
    // A session principal only ever sees its own proposals/audit rows.
    if (read && path === '/api/v1/permissions/status') {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
        if (denied) return denied;
      }
      return null;
    }
    if (read && path === '/api/v1/permission-proposals') {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
        if (denied) return denied;
      }
      return null; // handler scopes to the verified session user
    }
    const proposalMatch = /^\/api\/v1\/permission-proposals\/([^/]+)(?:\/(decide))?$/.exec(path);
    if (proposalMatch) {
      const proposalRow = db.prepare('SELECT project_id, user_id FROM permission_proposals WHERE id = ?')
        .get(decode(proposalMatch[1]));
      if (!proposalRow || (proposalRow.user_id !== ownerIdForRequest(c) && !authIsInstanceOwner(ctx))) {
        return authGateDeny(c, 404, 'authz/not-found', 'permission proposal not found for this principal');
      }
      const action = proposalMatch[2] === 'decide' ? 'approve' : 'read';
      const denied = authzRequire(c, ctx, { type: 'project', id: proposalRow.project_id, action });
      if (denied) return denied;
      return null;
    }
    if (read && path === '/api/v1/permissions/audit') {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
        if (denied) return denied;
        return null;
      }
      // Unscoped (no projectId) audit: the handler passes the verified session
      // user to permissions.events(), whose SQL predicate is `user_id = ?`
      // BEFORE LIMIT. Only the caller's own rows are returned, so this is safe
      // without a project column. Grants / revoke-all remain owner-only.
      return null;
    }

    // ---- V6.4 A05 follow-up: game role catalogue (read) ------------------------
    // game_workforce_roles is the built-in, static role catalogue. With a gameId
    // the per-game assignment overlay is returned, so that call must hold game
    // read (the /games/:id/workforce route is already gated by gameMatch).
    if (read && path === '/api/v1/game-studio/workforce/roles') {
      const gameId = c.req.query('gameId');
      if (gameId) {
        const denied = authzRequire(c, ctx, { type: 'game', id: gameId, action: 'read' });
        if (denied) return denied;
      }
      return null;
    }

    // ---- V6.4 A05 follow-up: attributed event feeds (migration 0065) ----------
    // These three event lists are safe to open to any signed-in principal because
    // their handlers put the ownership predicate IN SQL BEFORE the query's LIMIT:
    // only rows explicitly attributed to the caller's account / a readable
    // project / a readable organization are returned. Legacy rows with NULL
    // ownership never match and stay visible only on the instance-owner legacy
    // path. Plugin registry/config, plugin mutators and model-evolution
    // promote/rollback stay on the instance-owner fallthrough.
    if (read && (path === '/api/v1/model-evolution/events' || path === '/api/v1/commercial/events')) return null;
    if (read && /^\/api\/v1\/plugins\/[^/]+\/events$/.test(path)) return null;

    // ---- V6.4 A05 last slice: model-evolution reviews/champions/summary ----
    // A session review records the verified user (owner keeps the 'owner'
    // sentinel) and is also attributed through the migration-0065 promotion
    // events that reference it (account/tenant or w58-readable project). The
    // list predicate runs in SQL before LIMIT 300. Mutations need the stronger
    // (own user or write-level project) attribution. `promote` and `rollback`
    // mutate the global model_champions singleton per task_category and stay
    // owner-only on the fallthrough below.
    if (method === 'POST' && path === '/api/v1/model-evolution/reviews') return null;
    if (read && (path === '/api/v1/model-evolution/reviews'
      || path === '/api/v1/model-evolution/champions'
      || path === '/api/v1/model-evolution/summary')) return null;
    const modelReviewReadMatch = /^\/api\/v1\/model-evolution\/reviews\/([^/]+)$/.exec(path);
    if (read && modelReviewReadMatch) {
      const access = modelEvolutionReviewAccessForRequest(c, decode(modelReviewReadMatch[1]));
      if (!access.readable) {
        return authGateDeny(c, 404, 'authz/not-found', 'model evolution review not found for this principal');
      }
      return null;
    }
    const modelReviewWriteMatch = /^\/api\/v1\/model-evolution\/reviews\/([^/]+)\/(measurements|evaluate)$/.exec(path);
    if (method === 'POST' && modelReviewWriteMatch) {
      const access = modelEvolutionReviewAccessForRequest(c, decode(modelReviewWriteMatch[1]));
      if (!access.readable) {
        return authGateDeny(c, 404, 'authz/not-found', 'model evolution review not found for this principal');
      }
      if (!access.writable) {
        return authGateDeny(c, 403, 'authz/forbidden', 'this review is readable but not writable by this principal');
      }
      return null;
    }

    // ---- V6.4 A05 last slice: shared static game catalogues -----------------
    // The engine adapter names and the built-in creative-provider rows are
    // static repository metadata (like the built-in game role catalogue) and
    // carry no owner rows: any signed-in principal may read them. Detected
    // engine registry rows (local install paths/configured state) and
    // owner-registered custom providers are filtered out in the handlers for a
    // non-owner, and all engine/provider mutators stay owner-only below.
    if (read && path === '/api/v1/game-studio/engines') return null;
    if (read && path === '/api/v1/game-studio/creative-providers') return null;

    // ---- V6.4 A05 last slice: context graph (all rows are project-scoped) ---
    // context_nodes / context_edges carry project_id and the service already
    // filters every query by it (index canonical reads are project-filtered
    // too). Reads need project read; index/link need project write. The search
    // route was wired earlier and is unaffected.
    if (method === 'POST' && path === '/api/v1/context-graph/index') {
      const body = await c.req.json().catch(() => null);
      const projectId = authzRequestProjectId(c, body);
      if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for context-graph indexing');
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'write' });
      if (denied) return denied;
      return null;
    }
    if (method === 'POST' && path === '/api/v1/context-graph/links') {
      const body = await c.req.json().catch(() => null);
      const projectId = authzRequestProjectId(c, body);
      if (!projectId) return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required for a context-graph link');
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'write' });
      if (denied) return denied;
      return null;
    }
    const contextNodeMatch = /^\/api\/v1\/context-graph\/nodes\/([^/]+)$/.exec(path);
    if (read && contextNodeMatch) {
      const node = db.prepare('SELECT project_id FROM context_nodes WHERE id = ?').get(decode(contextNodeMatch[1]));
      if (!node) return authGateDeny(c, 404, 'authz/not-found', 'context node not found for this principal');
      const denied = authzRequire(c, ctx, { type: 'project', id: node.project_id, action: 'read' });
      if (denied) return denied;
      return null;
    }
    if (read && /^\/api\/v1\/context-graph\/(preview|summary|nodes|edges|impact)$/.test(path)) {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
        if (denied) return denied;
      }
      return null; // missing projectId keeps the handler's existing 400
    }

    // ---- V6.4 A05 last slice: commercial entitlement bookkeeping ------------
    // Templates are static product metadata. Every other commercial read and
    // own-tenant mutator is gated by the caller's w58 `cost` authority on an
    // organization in its OWN tenant (org_owner only; org_admin/lower and
    // explicit shares never get cost). Handlers use the session tenant, never
    // bootstrap.owner's tenant. The commercial/events feed keeps its earlier
    // account/org/project predicate and is not widened by this block.
    if (read && path === '/api/v1/commercial/templates') return null;
    if (read && (path === '/api/v1/commercial/editions' || path === '/api/v1/commercial/plan'
      || path === '/api/v1/commercial/overview' || path === '/api/v1/commercial/check')) {
      const denied = authzRequireTenantCost(c, ctx);
      if (denied) return denied;
      return null;
    }
    if (method === 'POST' && (path === '/api/v1/commercial/editions' || path === '/api/v1/commercial/plan'
      || path === '/api/v1/commercial/overrides' || path === '/api/v1/commercial/overrides/clear')) {
      const denied = authzRequireTenantCost(c, ctx);
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 A05 remaining: personal-memory routes (project-scoped) --------
    // Every memory row with a project_id is authorized through its OWN project:
    // reads need w58 project read, mutators need project write. Rows with a
    // NULL project_id stay instance-owner-only (404 for any other session).
    // Explicit-project export keeps its stronger project `export` gate; the
    // unscoped bundle is now admitted for sessions too and filtered to the same
    // readable project set in the handler (includeDeleted forced false and the
    // digest re-signed). memory/import and any other memory path stay on the
    // owner-only fallthrough below.
    if (read && path === '/api/v1/memory') {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
        if (denied) return denied;
      }
      return null;
    }
    if (read && (path === '/api/v1/memory/summary' || path === '/api/v1/memory/resolve' || path === '/api/v1/memory/retrieve')) {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
        if (denied) return denied;
      }
      return null; // a missing projectId keeps the handler's existing 400 / scoped summary
    }
    if (read && path === '/api/v1/memory/export') {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'export' });
        if (denied) return denied;
      }
      return null; // session export is always filtered + re-digested in the handler
    }
    if (method === 'POST' && path === '/api/v1/memory') {
      const body = await c.req.json().catch(() => null);
      const projectId = body && typeof body === 'object' && !Array.isArray(body)
        && typeof body.projectId === 'string' ? body.projectId.trim() : '';
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'write' });
        if (denied) return denied;
        return null;
      }
      if (authIsInstanceOwner(ctx)) return null; // legacy NULL-project memory creation
      return authGateDeny(c, 400, 'authz/invalid-request', 'projectId is required to create memory for a shared project');
    }
    const memoryRowMatch = /^\/api\/v1\/memory\/([^/]+)(?:\/versions)?$/.exec(path);
    if (memoryRowMatch && (read || method === 'PATCH')) {
      const row = db.prepare('SELECT id, project_id, status, expires_at FROM memory_entries WHERE id = ?').get(decode(memoryRowMatch[1]));
      if (!row) {
        if (authIsInstanceOwner(ctx)) return null; // owner keeps the handler's old 404
        return authGateDeny(c, 404, 'authz/not-found', 'memory not found for this principal');
      }
      if (row.project_id == null) {
        if (authIsInstanceOwner(ctx)) return null; // NULL-project rows = instance-owner-only
        return authGateDeny(c, 404, 'authz/not-found', 'memory not found for this principal');
      }
      const denied = authzRequire(c, ctx, { type: 'project', id: row.project_id, action: read ? 'read' : 'write' });
      if (denied) return denied;
      if (read && !authIsInstanceOwner(ctx) && memoryRowIsRevoked(row)) {
        return authGateDeny(c, 404, 'authz/not-found', 'memory not found for this principal');
      }
      return null;
    }
    const memoryMutationMatch = /^\/api\/v1\/memory\/([^/]+)\/(approve|reject|delete)$/.exec(path);
    if (method === 'POST' && memoryMutationMatch) {
      const row = db.prepare('SELECT id, project_id FROM memory_entries WHERE id = ?').get(decode(memoryMutationMatch[1]));
      if (!row) {
        if (authIsInstanceOwner(ctx)) return null;
        return authGateDeny(c, 404, 'authz/not-found', 'memory not found for this principal');
      }
      if (row.project_id == null) {
        if (authIsInstanceOwner(ctx)) return null;
        return authGateDeny(c, 404, 'authz/not-found', 'memory not found for this principal');
      }
      const denied = authzRequire(c, ctx, { type: 'project', id: row.project_id, action: 'write' });
      if (denied) return denied;
      return null;
    }

    // ---- V6.5 A09 D2: principal-scoped state summary and progress ----------
    // Both handlers now compute counts / lists from the caller's w58-accessible
    // projects (never a global table COUNT(*)). They are readable by any signed
    // in session, and the instance owner is no exception: an owner session only
    // sees its own account / readable projects / own devices / accessible
    // approvals. `/progress` with an explicit projectId additionally needs w58
    // project read BEFORE the handler runs, so a foreign (or cross-tenant) id is
    // a 404 authz/not-found and a read share works as intended. Session-free
    // (unconfigured auth) requests never reach this gate and keep the legacy
    // global behaviour.
    if (read && path === '/api/v1/state/summary') return null;
    if (read && path === '/api/v1/progress') {
      const projectId = c.req.query('projectId');
      if (projectId) {
        const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
        if (denied) return denied;
      }
      return null;
    }

    // ---- V6.5 A05 follow-up: project-scoped notifications --------------------
    // notifications carry no owner column: NOTIFICATION_SCOPE_SQL in the
    // handlers attributes each row only through a ref_id that resolves to a row
    // of the EXPLICIT project. Every session principal — including the instance
    // owner, who used to reach the legacy handler for ANY projectId — must hold
    // w58 project `read` for that explicit project. A project read share makes
    // its notifications readable; foreign/cross-tenant ids are 404 authz.
    // Signed-out callers were already rejected by the session gate above and
    // legacy (unconfigured) mode skips this gate entirely, so its behaviour is
    // unchanged. A missing projectId is left to the handler's existing 400.
    if (read && path === '/api/v1/notifications') {
      const projectId = c.req.query('projectId');
      if (!projectId) return null;
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
      if (denied) return denied;
      return null;
    }
    if (method === 'POST' && (path === '/api/v1/notifications/read-all'
      || /^\/api\/v1\/notifications\/[^/]+\/read$/.test(path))) {
      const body = await c.req.json().catch(() => null);
      const bodyProjectId = body && typeof body === 'object' && !Array.isArray(body)
        && typeof body.projectId === 'string' ? body.projectId.trim() : '';
      const queryProjectId = c.req.query('projectId');
      if (bodyProjectId && typeof queryProjectId === 'string' && queryProjectId.trim()
        && bodyProjectId !== queryProjectId.trim()) {
        return authGateDeny(c, 400, 'authz/invalid-request', 'projectId in query and body must match');
      }
      const projectId = bodyProjectId || (typeof queryProjectId === 'string' ? queryProjectId.trim() : '');
      if (!projectId) return null;
      const denied = authzRequire(c, ctx, { type: 'project', id: projectId, action: 'read' });
      if (denied) return denied;
      return null;
    }

    // ---- V6.4 O01 offline outbox ------------------------------------------
    // A live session is still required by the gate above when auth is
    // configured. Every outbox handler resolves the per-principal service and
    // re-authorizes the explicit scope / stored entry against w58 before it
    // reads or mutates anything, so this family never falls through to the
    // instance-owner-only default deny.
    // Only the exact wired shapes pass; any other outbox-prefixed path keeps
    // the instance-owner default (no prefix-based bypass of the fallthrough).
    if (path === '/api/v1/outbox' || path === '/api/v1/outbox/events'
      || path === '/api/v1/outbox/flush' || path === '/api/v1/outbox/pause'
      || path === '/api/v1/outbox/resume' || path === '/api/v1/outbox/gate'
      || /^\/api\/v1\/outbox\/[^/]+\/resolve$/.test(path)
      || /^\/api\/v1\/outbox\/[^/]+\/attachments\/[^/]+\/progress$/.test(path)) return null;

    // ---- V6.5 A06 D3: per-account plugin provider connections ----------------
    // Connection records are owned by the authenticated principal's userId
    // (`scope.userKey` is always server-derived from the session principal by
    // the handlers) and by an explicit validated workspace. The w67 gate now
    // admits any signed-in account, but only through w58 workspace access:
    //   * list / status .................. workspace `read` (explicit ?workspaceId=)
    //   * begin / disconnect / default ... workspace `write` (body.workspaceId)
    //   * callback ........................ workspace `write` for the
    //     state-indexed attempt AND attempt.userKey === principal userId
    // An omitted workspaceId keeps the handler's existing default resolution
    // (the caller's own default workspace), exactly as for the instance owner.
    // The instance owner is NOT a wildcard: it only ever sees its own userKey.
    // Legacy (auth unconfigured) never reaches this gate.
    if (read && (path === '/api/v1/plugins/connections' || path === '/api/v1/plugins/connections/status')) {
      const workspaceId = c.req.query('workspaceId');
      if (typeof workspaceId === 'string' && workspaceId.trim()) {
        const denied = authzRequire(c, ctx, { type: 'workspace', id: workspaceId.trim(), action: 'read' });
        if (denied) return denied;
      }
      return null;
    }
    if (method === 'POST' && /^\/api\/v1\/plugins\/connections\/[^/]+\/(?:begin|disconnect|default)$/.test(path)) {
      const body = await c.req.json().catch(() => null);
      const workspaceId = body && typeof body === 'object' && !Array.isArray(body) ? body.workspaceId : undefined;
      if (typeof workspaceId === 'string' && workspaceId.trim()) {
        const denied = authzRequire(c, ctx, { type: 'workspace', id: workspaceId.trim(), action: 'write' });
        if (denied) return denied;
      }
      return null;
    }
    if (read && /^\/api\/v1\/plugins\/connections\/[^/]+\/callback$/.test(path)) {
      const state = c.req.query('state');
      let indexed = typeof state === 'string' && state
        ? pluginConnectionAttempts.get(pluginConnectionStateHash(state)) ?? null
        : null;
      // An entry past lifecycle retention is left to the handler's normal
      // state_mismatch/attempt_expired outcome (never a fresh authz oracle).
      if (indexed && !(indexed.expiresAtMs + 60 * 60 * 1000 >= pluginConnectionNowMs())) indexed = null;
      if (indexed) {
        if (indexed.entry?.userKey !== ctx.principal?.userId) {
          return authGateDeny(c, 403, 'authz/forbidden', 'this connection attempt belongs to another account');
        }
        const denied = authzRequire(c, ctx, { type: 'workspace', id: indexed.entry.workspaceId, action: 'write' });
        if (denied) return denied;
      }
      return null;
    }
    const v7HealthGate = authorizeProjectHealthGate(c, ctx, authzRequire);
    if (v7HealthGate !== undefined) return v7HealthGate;
    const v7GraphGate = authorizeProjectGraphGate(c, ctx, authzRequire); if (v7GraphGate !== undefined) return v7GraphGate;
    // Everything not explicitly wired above keeps legacy behaviour ONLY for the
    // DB instance owner account. Other signed-in accounts fail closed instead
    // of silently executing handlers that still reference bootstrap.owner.
    if (authIsInstanceOwner(ctx)) return null;
    return authGateDeny(c, 403, 'authz/route-not-wired', 'this route is restricted to the instance owner until per-principal authorization is wired');
  };

  return { authorizeRequest };
}
