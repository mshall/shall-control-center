// Shall Control Center — local runtime app (Hono).
// Serves the branded shell, brand config, health/readiness, and exposes
// verified platform state (never fabricated) from the canonical store.
import { Hono } from 'hono';
import { openStore, migrate } from '@shall/shall-store';
import { IdentityService } from '@shall/shall-identity';
import { PolicyEngine, DEFAULT_EXECUTION_POLICIES, ApprovalService } from '@shall/shall-policy';
import { checkFlow, guardAiRequest, classifyContent, DATA_CLASSES } from '@shall/shall-classification';
import { KnowledgeService, CONTEXT_CATEGORIES } from '@shall/shall-knowledge';
import { WorkflowService, definitionOfDone } from '@shall/shall-flow';
import { ExecutionService } from '@shall/shall-execute';
import { AgentOrg } from '@shall/shall-agents';
import { DeviceService } from '@shall/shall-device';
import { loadBrand, DATA_DIR } from './brand.js';
import { renderShell } from './shell.js';
import { IntegrationsService, LLM_PROVIDERS, LoginSessions } from './integrations.js';
import { searchHuggingFace, evaluateEligibility, DiscoveryService } from '@shall/shall-model-discovery';
import { assessHardwareFit } from '@shall/shall-inference';
import { decompose } from '@shall/shall-backlog';
import { route, latestDecision } from '@shall/shall-router';
import { routeForRole } from '@shall/shall-router/roleRouting';
import { WorkforceService } from '@shall/shall-workforce';
import { CollabService } from '@shall/shall-collab';
import { PROVIDER_ADAPTERS, evaluateAdapter } from '@shall/shall-providers';
import { importRepo } from '@shall/shall-onboard';
import { doraMetrics, outcomesReport, NotificationCenter } from '@shall/shall-outcomes';
import { spawn } from 'node:child_process';
import { totalmem, homedir } from 'node:os';
import { statfsSync } from 'node:fs';
import { mkdirSync, existsSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

// Ollama resolution: user-space install preferred (same as Makefile), else PATH.
const OLLAMA_DEFAULT = join(homedir(), 'Library/Application Support/shall-control-center/tools/ollama/ollama');
const OLLAMA_BIN = process.env.SHALL_OLLAMA_BIN ?? (existsSync(OLLAMA_DEFAULT) ? OLLAMA_DEFAULT : 'ollama');
const OLLAMA_ENV = {
  ...process.env,
  OLLAMA_HOME: process.env.OLLAMA_HOME ?? join(homedir(), 'Library/Application Support/shall-control-center/tools/ollama-home'),
  OLLAMA_HOST: process.env.OLLAMA_HOST ?? '127.0.0.1:11434',
};

export function createApp({ dbPath, integrationsRunner, loginSpawner } = {}) {
  mkdirSync(DATA_DIR, { recursive: true });
  const db = openStore(dbPath ?? join(DATA_DIR, 'shall-control-center.db'));
  migrate(db);
  const identity = new IdentityService(db);
  const policy = new PolicyEngine(db);
  const approvals = new ApprovalService(db);
  const knowledge = new KnowledgeService(db);
  const workflow = new WorkflowService(db);
  const executor = new ExecutionService(db, policy);
  const agentOrg = new AgentOrg(db);
  const devices = new DeviceService(db);
  const integrations = new IntegrationsService(db, integrationsRunner ? { runner: integrationsRunner } : {});
  const workforce = new WorkforceService(db);
  const collab = new CollabService(db);
  const workforceSeed = workforce.seed(); // idempotent default org catalogue (§3)
  const brand = loadBrand(DATA_DIR);

  // First-run: bootstrap the owner from environment or leave for the setup UI.
  const ownerEmail = process.env.SHALL_OWNER_EMAIL || 'owner@shall.local';
  const ownerName = process.env.SHALL_OWNER_NAME || 'Shall';
  const bootstrap = identity.bootstrapOwner({ email: ownerEmail, displayName: ownerName, orgName: brand.organizationName });

  // Ensure every catalogued commercial LLM provider has a store row (§163:
  // status always derives from rows + live checks, never from UI assumptions).
  for (const def of LLM_PROVIDERS) {
    db.prepare(`INSERT INTO providers (id, user_id, kind, display_name, auth_status, eligibility_json)
      VALUES (?, ?, ?, ?, 'not_authenticated', '{}')
      ON CONFLICT (id) DO NOTHING`).run(`prv_${def.kind.replace(/-/g, '_')}`, bootstrap.owner.id, def.kind, def.name);
  }

  const app = new Hono();

  app.get('/', (c) => c.html(renderShell({ brand, bootstrap })));

  app.get('/api/v1/brand', (c) => c.json(brand));

  app.get('/api/v1/health', (c) => c.json({
    status: 'ok',
    app: brand.appName,
    version: '0.1.0',
    time: new Date().toISOString(),
  }));

  app.get('/api/v1/readiness', (c) => {
    const tables = db.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE type='table'").get().c;
    const migrations = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map(r => r.version);
    return c.json({ ready: tables > 0, migrations });
  });

  // Verified platform state only — counts derived from the canonical store, never invented.
  app.get('/api/v1/state/summary', (c) => {
    const count = (sql) => db.prepare(sql).get().c;
    return c.json({
      owner: { email: bootstrap.owner.email, displayName: bootstrap.owner.display_name, role: bootstrap.owner.role, bootstrapped: bootstrap.created },
      projects: count('SELECT COUNT(*) c FROM projects'),
      devices: count('SELECT COUNT(*) c FROM devices'),
      providers: count('SELECT COUNT(*) c FROM providers'),
      models: count('SELECT COUNT(*) c FROM models'),
      workItems: count('SELECT COUNT(*) c FROM work_items WHERE deleted_at IS NULL'),
      pendingApprovals: count("SELECT COUNT(*) c FROM approvals WHERE status='pending'"),
      executionPolicies: DEFAULT_EXECUTION_POLICIES,
      spendingPolicy: (() => { const p = policy.getPolicy('tenant', 'personal'); return { monthlyAdditionalBudgetCents: p.monthly_additional_budget_cents, categoriesEnabled: p.categoriesEnabled }; })(),
      cockpit: process.env.SHALL_COCKPIT_URL || 'http://localhost:5467/p/cezar/',
    });
  });

  // --- Projects overview (spec §79 drill-down): real rows with live work-item counts. ---
  app.get('/api/v1/projects', (c) => {
    const activeId = workforce.getSetting('active_project')?.id ?? null;
    const rows = db.prepare(`
      SELECT p.id, p.name, p.kind, p.description, p.created_at,
             (SELECT COUNT(*) FROM work_items w WHERE w.project_id = p.id) AS work_items,
             (SELECT COUNT(*) FROM work_items w WHERE w.project_id = p.id AND w.stage NOT IN ('done','blocked')) AS open_items
      FROM projects p ORDER BY p.created_at DESC`).all();
    return c.json({ projects: rows.map((r) => ({ ...r, active: r.id === activeId })) });
  });

  // --- Project creation + activation (project-centric workspace). ----------
  // Commands/initiatives always land under the ACTIVE project — personalProject()
  // resolves through the active_project setting first.
  app.post('/api/v1/projects', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!body.name?.trim()) return c.json({ error: 'a project name is required' }, 400);
    if (!['greenfield', 'existing'].includes(body.kind ?? 'greenfield')) return c.json({ error: 'kind must be greenfield or existing' }, 400);
    const ws = db.prepare('SELECT w.id FROM workspaces w JOIN organizations o ON o.id = w.org_id JOIN users u ON u.tenant_id = o.tenant_id WHERE u.id = ? LIMIT 1').get(bootstrap.owner.id)?.id;
    const id = `p_${randomUUID().slice(0, 8)}`;
    db.prepare('INSERT INTO projects (id, workspace_id, name, kind, description) VALUES (?,?,?,?,?)')
      .run(id, ws, body.name.trim(), body.kind ?? 'greenfield', body.description?.trim() || null);
    workforce.setSetting('active_project', { id }); // new projects become active immediately
    return c.json({ project: db.prepare('SELECT * FROM projects WHERE id = ?').get(id) }, 201);
  });

  app.post('/api/v1/projects/:id/activate', (c) => {
    const p = db.prepare('SELECT id FROM projects WHERE id = ?').get(c.req.param('id'));
    if (!p) return c.json({ error: 'not found' }, 404);
    workforce.setSetting('active_project', { id: p.id });
    return c.json({ active: p.id });
  });

  // --- Project workspace: context, structure, and domain knowledge (spec §86–§88). ---
  app.get('/api/v1/projects/:id/context', (c) => {
    const p = db.prepare('SELECT * FROM projects WHERE id = ?').get(c.req.param('id'));
    if (!p) return c.json({ error: 'not found' }, 404);
    const items = db.prepare(`SELECT id, title, kind, stage, priority, classification, created_at, deleted_at
      FROM work_items WHERE project_id = ? ORDER BY created_at DESC LIMIT 100`).all(p.id);
    return c.json({
      project: p,
      workItems: items,
      coverage: knowledge.coverage(p.id),
      records: knowledge.list({ projectId: p.id }).map((r) => ({
        id: r.id, category: r.category, docVersion: r.doc_version, verificationStatus: r.verification_status,
        classification: r.classification, createdAt: r.created_at, preview: r.content.slice(0, 240),
      })),
    });
  });

  app.get('/api/v1/projects/:id/context/export', (c) => {
    const p = db.prepare('SELECT id FROM projects WHERE id = ?').get(c.req.param('id'));
    if (!p) return c.json({ error: 'not found' }, 404);
    return c.json(knowledge.exportPackage(p.id));
  });

  // --- Repo onboarding (spec §5): only ever an explicit owner-typed path;
  // the import is read-only and the authorization is audit-logged. ---
  app.post('/api/v1/projects/:id/import-repo', async (c) => {
    const p = db.prepare('SELECT id FROM projects WHERE id = ?').get(c.req.param('id'));
    if (!p) return c.json({ error: 'not found' }, 404);
    const body = await c.req.json().catch(() => ({}));
    try {
      const result = importRepo(db, knowledge, { projectId: p.id, repoPath: body.path });
      return c.json(result, 201);
    } catch (err) {
      return c.json({ error: err.message }, 400);
    }
  });

  // --- GitHub integration (Phase 15): live git/gh status for a linked repo.
  // Read-only: status, branch tracking, recent commits. Never mutates. ---
  app.get('/api/v1/projects/:id/github', async (c) => {
    const p = db.prepare('SELECT id, name, repo_url, repo_path FROM projects WHERE id = ?').get(c.req.param('id'));
    if (!p) return c.json({ error: 'not found' }, 404);
    if (!p.repo_path) return c.json({ linked: false, repoUrl: p.repo_url ?? null });
    const { execFile } = await import('node:child_process');
    const run = (cmd, args) => new Promise((resolve) => {
      execFile(cmd, args, { cwd: p.repo_path, encoding: 'utf8', timeout: 10_000 }, (err, stdout) => resolve(err ? null : stdout.trim()));
    });
    const [branch, status, log, porcelain] = await Promise.all([
      run('git', ['rev-parse', '--abbrev-ref', 'HEAD']),
      run('git', ['status', '-sb']),
      run('git', ['log', '-5', '--format=%h%x09%ci%x09%s']),
      run('git', ['status', '--porcelain']),
    ]);
    const trackLine = (status ?? '').split('\n')[0] ?? '';
    const ahead = /ahead (\d+)/.exec(trackLine)?.[1] ?? '0';
    const behind = /behind (\d+)/.exec(trackLine)?.[1] ?? '0';
    const commits = (log ?? '').split('\n').filter(Boolean).map((l) => {
      const [hash, date, ...msg] = l.split('\t');
      return { hash, date: (date ?? '').slice(0, 16), message: msg.join('\t') };
    });
    const dirty = porcelain != null ? porcelain.split('\n').filter(Boolean).length : null;
    return c.json({
      linked: true, repoUrl: p.repo_url, repoPath: p.repo_path, branch,
      ahead: Number(ahead), behind: Number(behind), uncommittedFiles: dirty, commits,
    });
  });

  // --- Multi-cloud operations (Phase 18, §119/§158): live read-only AWS
  // inventory through the allowlisted adapter. Read-only is a hard gate —
  // provisioning/paid operations are rejected in the adapter itself. ---
  app.get('/api/v1/cloud/inventory', async (c) => {
    try {
      const { createCloudAdapters } = await import('@shall/shall-cloud');
      const aws = createCloudAdapters().aws;
      const [resources, caps] = [await aws.listResources(), aws.capabilities()];
      return c.json({
        provider: 'aws', readOnly: true, capabilities: caps,
        resources, count: resources.length,
        gate: 'read-only until a scoped, expiring owner authorization exists (§158); connection ≠ provisioning',
        fetchedAt: new Date().toISOString(),
      });
    } catch (err) {
      return c.json({ error: err.message, gate: 'inventory unavailable — credentials or CLI missing' }, 502);
    }
  });

  // --- Outcomes (REQ-029/031): DORA-style flow metrics + completed-work
  // report, all computed from real transition history. In-app notifications. ---
  const notifications = new NotificationCenter(db);
  app.get('/api/v1/outcomes', (c) => {
    const pid = c.req.query('project') || null; // null → whole-platform view
    return c.json({ scope: pid ?? 'all-projects', dora: doraMetrics(db, pid), report: outcomesReport(db, pid) });
  });
  app.get('/api/v1/notifications', (c) => c.json({
    notifications: notifications.list({ unreadOnly: c.req.query('unread') === '1' }),
    unread: notifications.unreadCount(),
  }));
  app.post('/api/v1/notifications/:id/read', (c) => c.json(notifications.markRead(c.req.param('id'))));
  app.post('/api/v1/notifications/read-all', (c) => c.json(notifications.markAllRead()));

  // --- Cost dashboard (§31, ADR-004): the $0 posture made visible. AWS Budgets
  // describe-budgets is free and read-only; Cost Explorer stays blocked
  // ($0.01/request violates the policy) — stated honestly, never probed. ---
  app.get('/api/v1/cost', async (c) => {
    let budgets = null;
    let budgetError = null;
    try {
      const { createCloudAdapters } = await import('@shall/shall-cloud');
      const aws = createCloudAdapters().aws;
      if (aws && typeof aws.cli === 'function') {
        const b = await aws.cli(['budgets', 'describe-budgets', '--account-id', '990597228737']);
        budgets = (b?.Budgets ?? []).map((x) => ({
          name: x.BudgetName,
          limit: x.BudgetLimit ? { amount: x.BudgetLimit.Amount, unit: x.BudgetLimit.Unit } : null,
          actual: x.CalculatedSpend?.ActualSpend ? { amount: x.CalculatedSpend.ActualSpend.Amount, unit: x.CalculatedSpend.ActualSpend.Unit } : null,
          forecast: x.CalculatedSpend?.ForecastedSpend ? { amount: x.CalculatedSpend.ForecastedSpend.Amount, unit: x.CalculatedSpend.ForecastedSpend.Unit } : null,
          type: x.BudgetType, timeUnit: x.TimeUnit,
        }));
      }
    } catch (err) { budgetError = err.message; }
    const providerRows = db.prepare('SELECT kind, auth_status FROM providers').all();
    const connections = db.prepare('SELECT provider, account_id, created_at FROM cloud_connections ORDER BY created_at DESC LIMIT 5').all();
    return c.json({
      policy: {
        rule: '$0 additional spending (ADR-004)',
        localInference: 'all local models run free on this machine',
        subscriptions: 'commercial providers use your existing subscriptions — no metered API keys are configured anywhere',
        paidApis: 'none configured; categories C-F require a scoped, expiring owner authorization before any paid operation',
        costExplorer: 'AWS Cost Explorer intentionally not queried ($0.01/request)',
      },
      aws: {
        accountId: '990597228737', sharedAccount: 'kiorly-clinics (read-only, do-not-deploy verdict in §31 assessment)',
        budgets, budgetError,
        connections,
      },
      providers: providerRows,
      generatedAt: new Date().toISOString(),
    });
  });

  // --- My Devices (spec §20–23). Local single-owner bootstrap: pairing codes are
  // issued to the bootstrapped owner; full auth middleware lands with Phase 3 UI. ---
  app.get('/api/v1/devices', (c) => {
    devices.reconcileOffline();
    return c.json({ devices: devices.listForUser(bootstrap.owner.id).map((d) => ({ ...d, public_key: undefined })) });
  });

  app.post('/api/v1/devices/pairing', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(devices.createPairingToken({ userId: bootstrap.owner.id, label: body.label ?? null }), 201);
  });

  app.post('/api/v1/devices/enroll', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const result = devices.enroll({ code: body.code, name: body.name, os: body.os, arch: body.arch, agentVersion: body.agentVersion, publicKeyPem: body.publicKeyPem ?? null });
      return c.json(result, 201);
    } catch (err) {
      return c.json({ error: err.message }, 400);
    }
  });

  app.post('/api/v1/devices/:id/heartbeat', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json(devices.heartbeat({ deviceId: c.req.param('id'), state: body.state, telemetry: body.telemetry }));
    } catch (err) {
      return c.json({ error: err.message }, 403);
    }
  });

  app.post('/api/v1/devices/:id/revoke', (c) => {
    try {
      devices.revoke(c.req.param('id'));
      return c.json({ revoked: true });
    } catch (err) {
      return c.json({ error: err.message }, 404);
    }
  });

  // --- Local Models (spec §49–67). Catalog entries from the canonical store only;
  // scores are the latest recorded per model (never estimated here). ---
  app.get('/api/v1/models', (c) => {
    const rows = db.prepare(`
      SELECT m.id, m.source, m.identifier, m.publisher, m.family, m.params_total, m.params_active,
             m.quantization, m.context_window, m.license, m.lifecycle, m.verified_at,
             (SELECT json_object('total', ms.total, 'level', ms.level, 'coverage', ms.evidence_coverage,
                                 'confidence', ms.confidence, 'categories', json(ms.categories_json))
              FROM model_scores ms
              WHERE ms.model_id = m.id ORDER BY ms.scored_at DESC LIMIT 1) AS latest_score_json,
             (SELECT json_group_array(json_object('device_id', mi.device_id, 'engine', mi.engine, 'state', mi.state))
              FROM model_installations mi WHERE mi.model_id = m.id) AS installations_json
      FROM models m ORDER BY m.discovered_at DESC`).all();
    const shapeScore = (raw) => {
      if (!raw) return null;
      const s = JSON.parse(raw);
      const categories = typeof s.categories === 'string' ? JSON.parse(s.categories) : (s.categories ?? {});
      // displayTotal: recorded total when present; otherwise the honest weighted
      // mean over the categories that were actually scored (never fabricated).
      let displayTotal = s.total;
      if (displayTotal == null) {
        const scored = Object.values(categories).filter((c) => c?.status === 'scored' && c?.value != null);
        const wsum = scored.reduce((a, c) => a + (c.weight ?? 1), 0);
        if (scored.length && wsum > 0) displayTotal = Math.round(scored.reduce((a, c) => a + c.value * (c.weight ?? 1), 0) / wsum * 10) / 10;
      }
      return { total: s.total, displayTotal, level: s.level, coverage: s.coverage, confidence: s.confidence, categories };
    };
    return c.json({
      models: rows.map((r) => ({
        ...r,
        latest_score_json: undefined,
        installations_json: undefined,
        latestScore: shapeScore(r.latest_score_json),
        installations: JSON.parse(r.installations_json ?? '[]'),
      })),
      note: 'Catalog data only. Benchmark scores appear here once Phase 14 verification runs.',
    });
  });

  // --- Data classification enforcement (spec §135) — decisions made in code. ---
  app.post('/api/v1/classification/check-flow', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(checkFlow({ dataClass: body.dataClass, channel: body.channel }));
  });

  app.post('/api/v1/classification/guard', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(guardAiRequest({ payload: body.payload, dataClass: body.dataClass, channel: body.channel, contentClassifier: classifyContent }));
  });

  app.get('/api/v1/classification/classes', (c) => c.json({ dataClasses: DATA_CLASSES }));

  // --- Approval workflow (spec §45–§46). Pending items surface on the shell. ---
  app.get('/api/v1/approvals', (c) => c.json({ approvals: approvals.list({ status: c.req.query('status') ?? null }) }));

  app.post('/api/v1/approvals', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!body.kind || !body.scope || !body.scopeId) return c.json({ error: 'kind, scope and scopeId are required' }, 400);
    const r = approvals.request({ kind: body.kind, scope: body.scope, scopeId: body.scopeId, payload: body.payload, requestedBy: bootstrap.owner.id, ttlMs: body.ttlMs });
    return c.json(r, 201);
  });

  app.post('/api/v1/approvals/:id/decide', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json(approvals.decide(c.req.param('id'), { decision: body.decision, decidedBy: bootstrap.owner.id, payload: body.payload }));
    } catch (err) {
      return c.json({ error: err.message }, 400);
    }
  });

  // --- Command Center initiatives (spec §100). Every submission passes the
  // classification guard BEFORE anything is stored (§135). ---
  const personalProject = () => {
    const activeId = workforce.getSetting('active_project')?.id;
    if (activeId) {
      const ap = db.prepare('SELECT * FROM projects WHERE id = ?').get(activeId);
      if (ap) return ap;
    }
    const ws = bootstrap.workspaceId
      ?? db.prepare('SELECT w.id FROM workspaces w JOIN organizations o ON o.id = w.org_id JOIN users u ON u.tenant_id = o.tenant_id WHERE u.id = ? LIMIT 1').get(bootstrap.owner.id)?.id;
    let p = db.prepare('SELECT * FROM projects WHERE workspace_id = ? LIMIT 1').get(ws);
    if (!p) {
      db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES (?,?,?,'greenfield')").run(`p_${randomUUID().slice(0, 8)}`, ws, 'Personal Engineering');
      p = db.prepare('SELECT * FROM projects WHERE workspace_id = ? LIMIT 1').get(ws);
    }
    return p;
  };

  app.post('/api/v1/initiatives', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!body.promptText?.trim()) return c.json({ error: 'a prompt is required' }, 400);
    const guard = guardAiRequest({ payload: body.promptText, channel: 'local_model', contentClassifier: classifyContent });
    if (guard.decision === 'deny') {
      return c.json({ error: `submission blocked: ${guard.reason}`, dataClass: guard.dataClass }, 422);
    }
    const project = personalProject();
    const id = `wi_${randomUUID().slice(0, 8)}`;
    db.prepare(`INSERT INTO work_items (id, project_id, kind, title, description, acceptance_json, priority, stage, classification)
                VALUES (?,?,?,?,?,?,?,'backlog',?)`).run(
      id, project.id, 'initiative',
      body.title ?? body.promptText.slice(0, 80),
      body.promptText,
      JSON.stringify({ promptDoc: body.promptDoc ?? null, dataClass: guard.dataClass, flowDecision: guard.decision }),
      ['low', 'medium', 'high', 'critical'].includes(body.priority) ? body.priority : 'medium',
      guard.dataClass.toLowerCase());
    // Link any pre-uploaded attachments to the new initiative (§103).
    if (Array.isArray(body.attachmentIds)) {
      const link = db.prepare('UPDATE attachments SET initiative_id = ? WHERE id = ? AND project_id = ?');
      for (const aid of body.attachmentIds) if (typeof aid === 'string') link.run(id, aid, project.id);
    }
    return c.json({ id, stage: 'backlog', dataClass: guard.dataClass, projectId: project.id }, 201);
  });

  app.get('/api/v1/initiatives', (c) => {
    const rows = db.prepare(`SELECT id, title, stage, priority, created_at FROM work_items WHERE kind = 'initiative' ORDER BY created_at DESC LIMIT 50`).all();
    const att = db.prepare('SELECT id, filename, mime, size_bytes FROM attachments WHERE initiative_id = ? ORDER BY created_at');
    return c.json({ initiatives: rows.map((r) => ({ ...r, attachments: att.all(r.id) })) });
  });

  // --- Prompt attachments (spec §103): any file type. Bytes on disk under
  // data/attachments/, indexed with sha256 in the canonical store. ---
  const ATTACH_DIR = join(DATA_DIR, 'attachments');
  mkdirSync(ATTACH_DIR, { recursive: true });
  const MAX_ATTACHMENT = 25 * 1024 * 1024; // 25 MiB per file

  app.post('/api/v1/attachments', async (c) => {
    const form = await c.req.parseBody().catch(() => null);
    const file = form?.file;
    if (!file || typeof file.arrayBuffer !== 'function') return c.json({ error: 'a file field named "file" is required' }, 400);
    const buf = Buffer.from(await file.arrayBuffer());
    if (buf.length === 0) return c.json({ error: 'empty file' }, 400);
    if (buf.length > MAX_ATTACHMENT) return c.json({ error: 'file exceeds the 25 MiB limit' }, 413);
    const project = personalProject();
    const id = `at_${randomUUID().slice(0, 8)}`;
    const safeName = String(file.name ?? 'file').replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'file';
    const sha256 = createHash('sha256').update(buf).digest('hex');
    const relPath = join('attachments', `${id}_${safeName}`);
    writeFileSync(join(DATA_DIR, relPath), buf);
    const mime = typeof file.type === 'string' && file.type ? file.type : 'application/octet-stream';
    db.prepare(`INSERT INTO attachments (id, project_id, initiative_id, filename, mime, size_bytes, sha256, path)
                VALUES (?,?,NULL,?,?,?,?,?)`).run(id, project.id, safeName, mime, buf.length, sha256, relPath);
    return c.json({ id, filename: safeName, mime, sizeBytes: buf.length, sha256 }, 201);
  });

  app.get('/api/v1/attachments/:id/file', (c) => {
    const row = db.prepare('SELECT * FROM attachments WHERE id = ?').get(c.req.param('id'));
    if (!row) return c.json({ error: 'attachment not found' }, 404);
    const abs = join(DATA_DIR, row.path);
    if (!existsSync(abs)) return c.json({ error: 'file bytes missing on disk' }, 410);
    return new Response(readFileSync(abs), {
      headers: { 'content-type': row.mime, 'content-disposition': `inline; filename="${row.filename.replace(/"/g, '')}"` },
    });
  });

  // --- Prompt Center: queued prompt runs with a visible action stream. ------
  // One prompt = one durable run row. A single in-process worker drains the
  // queue sequentially; every step is appended to steps_json so the UI can
  // show exactly what happened (Claude Code-style), never a black box.
  const promptQueue = [];
  let promptWorker = null;

  const runSteps = {
    get: (id) => JSON.parse(db.prepare('SELECT steps_json FROM prompt_runs WHERE id = ?').get(id)?.steps_json ?? '[]'),
    push(id, label, detail = '') {
      const steps = runSteps.get(id);
      steps.push({ ts: new Date().toISOString(), label, detail });
      db.prepare('UPDATE prompt_runs SET steps_json = ? WHERE id = ?').run(JSON.stringify(steps), id);
    },
  };

  async function processPromptRun(runId) {
    const run = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(runId);
    if (!run || run.status !== 'queued') return;
    db.prepare("UPDATE prompt_runs SET status='running', started_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").run(runId);
    const finish = (status, patch = {}) => {
      db.prepare("UPDATE prompt_runs SET status=?, output_text=?, provider=?, model=?, error=?, completed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?")
        .run(status, patch.output ?? null, patch.provider ?? null, patch.model ?? null, patch.error ?? null, runId);
    };
    try {
      runSteps.push(runId, 'Prompt received', `${run.prompt_text.length} chars · priority ${run.priority}`);

      // Step 1: classification gate (§135) — decide where this may run.
      const guard = guardAiRequest({ payload: run.prompt_text, channel: 'local_model', contentClassifier: classifyContent });
      runSteps.push(runId, 'Classification', `${guard.dataClass} · ${guard.decision === 'deny' ? 'blocked: ' + guard.reason : 'allowed'}`);
      if (guard.decision === 'deny') return finish('blocked', { error: guard.reason });

      // Step 2: durable work item under the run's project.
      const wiId = `wi_${randomUUID().slice(0, 8)}`;
      db.prepare(`INSERT INTO work_items (id, project_id, kind, title, description, acceptance_json, priority, stage, classification)
                  VALUES (?,?,?,?,?,?,'medium','backlog',?)`)
        .run(wiId, run.project_id, 'initiative', run.prompt_text.slice(0, 80), run.prompt_text,
          JSON.stringify({ dataClass: guard.dataClass }), guard.dataClass.toLowerCase());
      db.prepare('UPDATE prompt_runs SET work_item_id = ? WHERE id = ?').run(wiId, runId);
      db.prepare("UPDATE work_items SET stage='in_progress' WHERE id=?").run(wiId);
      collab.publish({ type: 'TASK_CREATED', projectId: run.project_id, workItemId: wiId, actorKind: 'human', payload: { title: run.prompt_text.slice(0, 80) } });
      runSteps.push(runId, 'Work item created', wiId);

      // Step 3: route through the workforce router (gates + weighted scoring).
      const decision = routeForRole(db, wiId, 'backend-engineer', {});
      for (const line of decision.rationale) runSteps.push(runId, 'Routing', line);
      if (decision.decision === 'waiting') {
        collab.publish({ type: 'AGENT_BLOCKED', projectId: run.project_id, workItemId: wiId, actorKind: 'system', payload: { reason: 'no eligible capacity' } });
        db.prepare("UPDATE work_items SET stage='waiting_for_authorized_execution_capacity' WHERE id=?").run(wiId);
        return finish('waiting', { error: 'No eligible execution capacity — connect a provider (Integrations tab) or start a local model (Models tab).' });
      }

      // Step 4: execute — provider CLI via ExecutionService, local via Ollama.
      if (decision.capacity.type === 'provider_cli') {
        const kind = decision.capacity.kind;
        runSteps.push(runId, 'Dispatch', `provider CLI "${kind}" (subscription, unattended-eligible)`);
        collab.publish({ type: 'TASK_STARTED', projectId: run.project_id, workItemId: wiId, actorKind: 'agent', payload: { provider: kind } });
        const result = await executor.dispatch({ workItemId: wiId, provider: kind, category: 'B' });
        if (result.status === 'completed') {
          runSteps.push(runId, 'Completed', `exit 0 in ${(result.durationMs / 1000).toFixed(1)}s · sha256 ${result.outputHash.slice(0, 12)}…`);
          db.prepare("UPDATE work_items SET stage='done' WHERE id=?").run(wiId);
          collab.publish({ type: 'TASK_COMPLETED', projectId: run.project_id, workItemId: wiId, actorKind: 'agent', payload: { provider: kind } });
          return finish('completed', { output: result.outputExcerpt, provider: kind });
        }
        runSteps.push(runId, 'Dispatch ended', `${result.status}${result.reason ? ': ' + result.reason : ''}`);
        if (result.status === 'blocked' || result.status.startsWith('waiting')) {
          db.prepare("UPDATE work_items SET stage='waiting_for_authorized_execution_capacity' WHERE id=?").run(wiId);
          return finish(result.status === 'blocked' ? 'blocked' : 'waiting', { error: result.reason, provider: kind });
        }
        db.prepare("UPDATE work_items SET stage='failed' WHERE id=?").run(wiId);
        return finish('failed', { output: result.outputExcerpt, error: `exit ${result.exitCode}`, provider: kind });
      }

      // local model path
      const modelId = decision.capacity.identifier;
      runSteps.push(runId, 'Dispatch', `local model "${modelId}" via Ollama (on-device, private)`);
      collab.publish({ type: 'TASK_STARTED', projectId: run.project_id, workItemId: wiId, actorKind: 'agent', payload: { model: modelId } });
      const started = Date.now();
      const res = await fetch('http://127.0.0.1:11434/api/generate', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: modelId, prompt: run.prompt_text, stream: false }),
      });
      if (!res.ok) throw new Error(`ollama generate → HTTP ${res.status}`);
      const out = (await res.json()).response ?? '';
      runSteps.push(runId, 'Completed', `${(Date.now() - started) / 1000}s · ${out.length} chars`);
      db.prepare("UPDATE work_items SET stage='done' WHERE id=?").run(wiId);
      collab.publish({ type: 'TASK_COMPLETED', projectId: run.project_id, workItemId: wiId, actorKind: 'agent', payload: { model: modelId } });
      return finish('completed', { output: out.slice(0, 20000), model: modelId });
    } catch (err) {
      runSteps.push(runId, 'Error', err.message);
      return finish('failed', { error: err.message });
    }
  }

  async function drainPromptQueue() {
    if (promptWorker) return;
    promptWorker = (async () => {
      while (promptQueue.length) {
        const next = promptQueue.shift();
        db.prepare('UPDATE prompt_runs SET position = ? WHERE id = ?').run(0, next);
        await processPromptRun(next);
      }
      promptWorker = null;
    })();
    await promptWorker;
  }

  app.post('/api/v1/prompts', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!body.promptText?.trim()) return c.json({ error: 'a prompt is required' }, 400);
    const project = personalProject();
    const id = `pr_${randomUUID().slice(0, 8)}`;
    db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, priority, position) VALUES (?,?,?,?,?)')
      .run(id, project.id, body.promptText, ['low', 'medium', 'high', 'critical'].includes(body.priority) ? body.priority : 'medium', promptQueue.length + 1);
    promptQueue.push(id);
    drainPromptQueue(); // fire-and-forget; worker guards re-entry
    return c.json({ id, position: promptQueue.length, projectId: project.id }, 201);
  });

  app.get('/api/v1/prompts', (c) => {
    const project = personalProject();
    const rows = db.prepare('SELECT * FROM prompt_runs WHERE project_id = ? ORDER BY created_at ASC LIMIT 200').all(project.id);
    return c.json({
      runs: rows.map((r) => ({ ...r, steps: JSON.parse(r.steps_json) })),
      queued: promptQueue.length,
    });
  });

  app.post('/api/v1/prompts/:id/cancel', (c) => {
    const run = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(c.req.param('id'));
    if (!run) return c.json({ error: 'not found' }, 404);
    if (run.status !== 'queued') return c.json({ error: `cannot cancel a run in status ${run.status}` }, 409);
    const i = promptQueue.indexOf(run.id);
    if (i >= 0) promptQueue.splice(i, 1);
    db.prepare("UPDATE prompt_runs SET status='cancelled', completed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").run(run.id);
    return c.json({ cancelled: run.id });
  });

  // --- Project deletion: unlink (records only) or delete (records + files).
  // Linked repos are read-only imports and are NEVER touched on disk. ---
  app.delete('/api/v1/projects/:id', (c) => {
    const p = db.prepare('SELECT * FROM projects WHERE id = ?').get(c.req.param('id'));
    if (!p) return c.json({ error: 'not found' }, 404);
    const mode = c.req.query('mode') === 'files' ? 'files' : 'unlink';
    const itemIds = db.prepare('SELECT id FROM work_items WHERE project_id = ?').all(p.id).map((r) => r.id);
    let filesRemoved = 0;
    if (mode === 'files') {
      for (const a of db.prepare('SELECT path FROM attachments WHERE project_id = ?').all(p.id)) {
        const abs = join(DATA_DIR, a.path);
        try { if (existsSync(abs)) { rmSync(abs); filesRemoved++; } } catch { /* count honestly */ }
      }
    }
    const del = (sql, ...args) => db.prepare(sql).run(...args);
    // FK-deferred cascade: this project's rows only, checks re-enabled after.
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      for (const id of itemIds) {
        del('DELETE FROM stage_transitions WHERE work_item_id = ?', id);
        del('DELETE FROM work_item_deps WHERE work_item_id = ? OR depends_on_id = ?', id, id);
        del('DELETE FROM checkpoints WHERE work_item_id = ?', id);
        del('DELETE FROM routing_decisions WHERE work_item_id = ?', id);
        del('DELETE FROM agent_events WHERE work_item_id = ?', id);
        del('DELETE FROM approvals WHERE scope_id = ?', id);
        del('DELETE FROM audit_events WHERE work_item_id = ?', id);
        del('DELETE FROM notifications WHERE ref_id = ?', id);
      }
      del('DELETE FROM attachments WHERE project_id = ?', p.id);
      del('DELETE FROM prompt_runs WHERE project_id = ?', p.id);
      del('DELETE FROM work_items WHERE project_id = ?', p.id);
      del('DELETE FROM knowledge_records WHERE project_id = ?', p.id);
      del('DELETE FROM project_teams WHERE project_id = ?', p.id);
      del('DELETE FROM agent_events WHERE project_id = ?', p.id);
      del('DELETE FROM repositories WHERE project_id = ?', p.id);
      del('DELETE FROM projects WHERE id = ?', p.id);
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
    const active = workforce.getSetting('active_project');
    if (active?.id === p.id) workforce.setSetting('active_project', { id: null });
    return c.json({ deleted: p.id, mode, workItemsRemoved: itemIds.length, filesRemoved });
  });

  // --- AI Engineering Workforce (WORKFORCE_EXTENSION_SPEC): org structure,
  // role catalogue, routing matrix, workload targets, collaboration feed. ---
  app.get('/api/v1/workforce', (c) => {
    const providerRows = db.prepare('SELECT kind, auth_status, eligibility_json FROM providers').all();
    const providerStatus = {};
    for (const p of providerRows) providerStatus[p.kind] = p.auth_status === 'authenticated' ? 'connected' : 'not_authenticated';
    const allocation = workforce.actualAllocation();
    return c.json({
      stats: workforceSeed.departments ? workforce.stats() : workforce.stats(),
      org: workforce.orgChart(),
      targets: workforce.listTargets(),
      actual: allocation,
      providerStatus,
      settings: { concurrency: workforce.getSetting('concurrency'), automation: workforce.getSetting('automation') },
    });
  });

  app.get('/api/v1/workforce/roles', (c) => c.json({ roles: workforce.listRoles({ department: c.req.query('department'), includeArchived: c.req.query('archived') === '1' }) }));
  app.post('/api/v1/workforce/roles', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    try { return c.json(workforce.createRole(b), 201); } catch (e) { return c.json({ error: e.message }, 400); }
  });
  app.get('/api/v1/workforce/roles/:slug', (c) => {
    try {
      const role = workforce.getRole(c.req.param('slug'));
      return c.json({ role, versions: workforce.roleVersions(role.id), routingPref: workforce.getRoutingPref(role.id) });
    } catch (e) { return c.json({ error: e.message }, 404); }
  });
  app.patch('/api/v1/workforce/roles/:slug', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    try { return c.json(workforce.updateRole(c.req.param('slug'), b)); } catch (e) { return c.json({ error: e.message }, 400); }
  });
  app.post('/api/v1/workforce/roles/:slug/clone', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    try { return c.json(workforce.cloneRole(c.req.param('slug'), b), 201); } catch (e) { return c.json({ error: e.message }, 400); }
  });
  app.post('/api/v1/workforce/roles/:slug/archive', (c) => {
    try { return c.json(workforce.archiveRole(c.req.param('slug'))); } catch (e) { return c.json({ error: e.message }, 404); }
  });
  app.post('/api/v1/workforce/roles/:slug/restore/:version', (c) => {
    try { return c.json(workforce.restoreRoleVersion(c.req.param('slug'), Number(c.req.param('version')))); } catch (e) { return c.json({ error: e.message }, 400); }
  });

  app.get('/api/v1/workforce/matrix', (c) => {
    const providerRows = db.prepare('SELECT kind, auth_status FROM providers').all();
    const providerStatus = {};
    for (const p of providerRows) providerStatus[p.kind] = p.auth_status === 'authenticated' ? 'connected' : 'not_authenticated';
    return c.json({ matrix: workforce.assignmentMatrix(providerStatus) });
  });
  app.post('/api/v1/workforce/matrix/:slug', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    try { return c.json(workforce.setRoutingPref(c.req.param('slug'), b)); } catch (e) { return c.json({ error: e.message }, 400); }
  });
  app.post('/api/v1/workforce/matrix/restore-defaults', (c) => c.json(workforce.restoreRecommendedRouting()));

  app.get('/api/v1/workforce/targets', (c) => c.json({ targets: workforce.listTargets(), actual: workforce.actualAllocation() }));
  app.post('/api/v1/workforce/targets', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    try { return c.json({ targets: workforce.setTarget(b) }); } catch (e) { return c.json({ error: e.message }, 400); }
  });

  app.get('/api/v1/workforce/templates', (c) => c.json({ templates: workforce.listTemplates() }));
  app.post('/api/v1/projects/:id/team', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    try { return c.json(workforce.applyTemplate(c.req.param('id'), b.template ?? 'standard')); } catch (e) { return c.json({ error: e.message }, 400); }
  });
  app.get('/api/v1/projects/:id/team', (c) => c.json({ team: workforce.projectTeam(c.req.param('id')) }));

  // Role-aware routing: pick capacity for a work item through a role lens.
  app.post('/api/v1/flow/:id/route-role', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    if (!b.role) return c.json({ error: 'role is required' }, 400);
    try { return c.json(routeForRole(db, c.req.param('id'), b.role, { mode: b.mode })); }
    catch (e) { return c.json({ error: e.message }, 400); }
  });

  // Collaboration: publish events, item timeline, org-wide feed.
  app.post('/api/v1/collab/events', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    try { return c.json(collab.publish(b), 201); } catch (e) { return c.json({ error: e.message, reason: e.reason }, 400); }
  });
  app.get('/api/v1/collab/feed', (c) => c.json(collab.feed({ projectId: c.req.query('project') })));
  app.get('/api/v1/flow/:id/timeline', (c) => c.json({ timeline: collab.timeline(c.req.param('id')) }));

  // --- Engineering knowledge (spec §86–§88): provider-independent, versioned,
  // portable project context. Applies to Shall Control Center itself. ---
  app.get('/api/v1/knowledge/categories', (c) => c.json({ categories: CONTEXT_CATEGORIES }));

  app.get('/api/v1/knowledge/coverage', (c) => c.json({ coverage: knowledge.coverage(personalProject().id) }));

  app.get('/api/v1/knowledge', (c) => {
    const category = c.req.query('category') ?? null;
    return c.json({ records: knowledge.list({ projectId: personalProject().id, category }) });
  });

  app.post('/api/v1/knowledge', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json(knowledge.upsert({
        projectId: personalProject().id, category: body.category, content: body.content,
        sourceUri: body.sourceUri ?? null, classification: body.classification ?? 'internal',
      }), 201);
    } catch (err) {
      return c.json({ error: err.message }, 400);
    }
  });

  app.post('/api/v1/knowledge/:id/verify', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json(knowledge.verify(c.req.param('id'), { evidence: body.evidence }));
    } catch (err) {
      return c.json({ error: err.message }, 400);
    }
  });

  app.get('/api/v1/knowledge/export', (c) => c.json(knowledge.exportPackage(personalProject().id)));

  app.post('/api/v1/knowledge/import', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json(knowledge.importPackage(personalProject().id, body));
    } catch (err) {
      return c.json({ error: err.message }, 400);
    }
  });

  // --- Engineering workflow (spec §76–§79): guarded Kanban transitions. ---
  app.get('/api/v1/flow/board', (c) => c.json({ board: workflow.board(personalProject().id) }));

  app.get('/api/v1/flow/waiting', (c) => c.json({ waiting: workflow.waiting(personalProject().id) }));

  app.get('/api/v1/flow/:id/history', (c) => {
    try {
      return c.json({ history: workflow.history(c.req.param('id')) });
    } catch (err) {
      return c.json({ error: err.message }, 404);
    }
  });

  app.post('/api/v1/flow/:id/transition', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json(workflow.transition(c.req.param('id'), {
        to: body.to, evidence: body.evidence ?? null, actor: bootstrap.owner.email,
        dodOverride: body.dodOverride?.by ? body.dodOverride : (body.dodOverride === true ? { by: 'owner', reason: body.dodOverrideReason ?? null } : null),
      }));
    } catch (err) {
      return c.json({ error: err.message }, 400);
    }
  });

  // --- Execution dispatch (spec §40–§47): all three gates enforced in code. ---
  app.post('/api/v1/execute/:workItemId', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const result = await executor.dispatch({ workItemId: c.req.param('workItemId'), provider: body.provider ?? 'codex', category: body.category ?? 'B' });
      const code = result.status === 'completed' ? 200 : result.status === 'blocked' ? 403 : result.status.startsWith('waiting') ? 202 : 500;
      return c.json(result, code);
    } catch (err) {
      return c.json({ error: err.message }, 400);
    }
  });

  // --- Onboarding (Phase 10): real readiness checklist, computed from the
  // canonical store — every item is verifiable, nothing assumed. ---
  app.get('/api/v1/onboarding/status', (c) => {
    const count = (sql) => db.prepare(sql).get().c;
    const hasActiveModel = count("SELECT COUNT(*) c FROM models WHERE lifecycle IN ('qualified','active')") > 0;
    const hasAuthProvider = count("SELECT COUNT(*) c FROM providers WHERE auth_status = 'authenticated'") > 0;
    const hasDevice = count("SELECT COUNT(*) c FROM devices WHERE state IN ('online','busy')") > 0;
    const checks = [
      { id: 'owner', label: 'Owner identity bootstrapped', done: Boolean(bootstrap.owner?.id), evidence: bootstrap.owner?.email },
      { id: 'model', label: 'At least one local model active', done: hasActiveModel, evidence: hasActiveModel ? `${count("SELECT COUNT(*) c FROM models WHERE lifecycle IN ('qualified','active')")} active` : 'run: make inference-start && ollama pull qwen3-coder:30b' },
      { id: 'provider', label: 'At least one provider authenticated', done: hasAuthProvider, evidence: hasAuthProvider ? 'codex verified' : 'run: codex login / claude auth login' },
      { id: 'device', label: 'At least one device online', done: hasDevice, evidence: hasDevice ? 'device heartbeats live' : 'optional: scripts/install-device-agent.sh install <code>' },
      { id: 'knowledge', label: 'Engineering context seeded', done: count('SELECT COUNT(*) c FROM knowledge_records') > 0, evidence: 'run: node scripts/seed-knowledge.mjs' },
    ];
    return c.json({ complete: checks.every((x) => x.done), checks });
  });

  // --- Virtual engineering org (spec §94–§97, PART XV) ---
  const orgId = () => db.prepare('SELECT org_id FROM workspaces w JOIN projects p ON p.workspace_id = w.id WHERE p.id = ?').get(personalProject().id).org_id;

  app.get('/api/v1/agents', (c) => c.json({ agents: agentOrg.list(orgId()) }));

  app.post('/api/v1/agents/bootstrap', (c) => c.json(agentOrg.bootstrapStandardOrg(orgId()), 201));

  app.get('/api/v1/flow/:id/team', (c) => c.json({ team: agentOrg.team(c.req.param('id')) }));

  app.post('/api/v1/flow/:id/assign', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json(agentOrg.assign({ agentId: body.agentId, taskRef: c.req.param('id') }), 201);
    } catch (err) {
      return c.json({ error: err.message }, 400);
    }
  });

  // --- Integrations Center (spec §40, §119, §154): commercial LLM providers,
  // cloud providers, remote access and storage — live-checked, never assumed. ---
  app.get('/api/v1/integrations', async (c) => c.json(await integrations.full()));

  // --- Provider adapter contract (REQ-015, spec §40): formal capabilities +
  // compliance evaluated against the LIVE providers table. ---
  app.get('/api/v1/integrations/adapters', (c) => {
    const rows = Object.fromEntries(db.prepare('SELECT kind, auth_status, eligibility_json FROM providers').all().map((r) => [r.kind, r]));
    return c.json({
      adapters: PROVIDER_ADAPTERS.map((a) => ({ ...a, live: evaluateAdapter(a, rows[a.kind] ?? null) })),
    });
  });

  app.post('/api/v1/integrations/providers/:kind/refresh', async (c) => {
    const def = LLM_PROVIDERS.find((d) => d.kind === c.req.param('kind'));
    if (!def) return c.json({ error: 'unknown provider kind' }, 404);
    return c.json(await integrations.providerStatus(def));
  });

  // Browser sign-in orchestration: the shell launches each provider's own CLI
  // login flow and surfaces the auth URL / device code in the UI. Credentials
  // stay inside the provider CLI — they never pass through this app.
  const logins = new LoginSessions({
    spawner: loginSpawner ?? undefined,
    onSettled: async (kind) => {
      const def = LLM_PROVIDERS.find((d) => d.kind === kind);
      if (def) await integrations.providerStatus(def);
    },
  });

  app.post('/api/v1/integrations/providers/:kind/connect', (c) => {
    try {
      return c.json(logins.start(c.req.param('kind')), 202);
    } catch (err) {
      return c.json({ error: err.message }, 404);
    }
  });

  app.get('/api/v1/integrations/providers/:kind/connect', (c) => c.json(logins.snapshot(c.req.param('kind'))));

  // --- Cockpit manager (spec §15): start/stop the Cezar orchestration
  // cockpit from the shell and embed it in a tab instead of a new page. ---
  let cockpitProc = null;
  const cockpitUrl = process.env.SHALL_COCKPIT_URL || 'http://localhost:5467/p/cezar/';
  const cockpitUp = async () => {
    try { const r = await fetch('http://localhost:5467/p/cezar/', { signal: AbortSignal.timeout(2500) }); return r.ok; }
    catch { return false; }
  };
  app.get('/api/v1/cockpit/status', async (c) => c.json({ running: await cockpitUp(), url: cockpitUrl, managedPid: cockpitProc?.pid ?? null }));

  app.post('/api/v1/cockpit/start', async (c) => {
    if (await cockpitUp()) return c.json({ running: true, url: cockpitUrl, note: 'already running' });
    if (!cockpitProc) {
      cockpitProc = spawn('npm', ['run', 'dev'], {
        cwd: join(process.cwd(), 'vendor', 'cezar'),
        env: { ...process.env, CEZ_API_PORT: '5467' },
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true, // own process group so Stop kills the whole vite tree, not just npm
      });
      cockpitProc.on('close', () => { cockpitProc = null; });
      cockpitProc.on('error', () => { cockpitProc = null; });
    }
    for (let i = 0; i < 30 && !(await cockpitUp()); i++) await new Promise((r) => setTimeout(r, 1000));
    const running = await cockpitUp();
    return c.json({ running, url: cockpitUrl }, running ? 200 : 202);
  });

  app.post('/api/v1/cockpit/stop', async (c) => {
    if (cockpitProc) {
      try { process.kill(-cockpitProc.pid, 'SIGTERM'); } catch { /* group kill unavailable */ }
      cockpitProc.kill?.();
      // Fallback: grandchildren can escape the group (npm wrappers); the
      // --port 5467 marker uniquely identifies what THIS shell started.
      spawn('pkill', ['-TERM', '-f', 'vendor/cezar.*--port 5467'], { stdio: 'ignore' });
      cockpitProc = null;
    }
    return c.json({ stopped: true, note: 'only the cockpit started from this shell is stopped; externally started instances are left alone' });
  });

  // --- Kanban board data (spec §76–§79): full item lists per stage, plus the
  // soft-deleted column. Deleted rows keep their history for audit (§163). ---
  app.get('/api/v1/flow/board-full', (c) => {
    const rows = db.prepare(`SELECT id, title, kind, stage, priority, classification, created_at
      FROM work_items WHERE project_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 200`).all(personalProject().id);
    const stages = {};
    for (const r of rows) (stages[r.stage] ??= []).push(r);
    const deleted = db.prepare(`SELECT id, title, kind, stage, priority, deleted_at, deleted_reason
      FROM work_items WHERE project_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 50`).all(personalProject().id);
    return c.json({ stages, deleted, total: rows.length });
  });

  // --- Work item detail: full record + transition history + assigned team. ---
  app.get('/api/v1/flow/:id', (c) => {
    const item = db.prepare('SELECT * FROM work_items WHERE id = ?').get(c.req.param('id'));
    if (!item) return c.json({ error: 'not found' }, 404);
    const { acceptance_json, ...rest } = item;
    return c.json({
      item: { ...rest, acceptance: acceptance_json ? JSON.parse(acceptance_json) : null },
      history: workflow.history(item.id),
      team: agentOrg.team(item.id),
      routing: latestDecision(db, item.id),
      dod: definitionOfDone(db, item.id),
    });
  });

  app.get('/api/v1/flow/:id/dod', (c) => {
    try { return c.json(definitionOfDone(db, c.req.param('id'))); }
    catch (err) { return c.json({ error: err.message }, 404); }
  });

  // --- Intelligent routing (REQ-012/017/020): compute and durably record a
  // provider/model/device decision from live eligibility. Never assumes. ---
  app.post('/api/v1/flow/:id/route', (c) => {
    try {
      return c.json(route(db, c.req.param('id')), 201);
    } catch (err) {
      return c.json({ error: err.message }, /not found/.test(err.message) ? 404 : 400);
    }
  });
  app.get('/api/v1/flow/:id/routing', (c) => {
    const d = latestDecision(db, c.req.param('id'));
    if (!d) return c.json({ error: 'no routing decision recorded yet' }, 404);
    return c.json(d);
  });

  // --- Soft delete / restore. Deletion is owner-managed and reversible. ---
  app.post('/api/v1/flow/:id/delete', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const item = db.prepare('SELECT id, deleted_at FROM work_items WHERE id = ?').get(c.req.param('id'));
    if (!item) return c.json({ error: 'not found' }, 404);
    if (item.deleted_at) return c.json({ error: 'already deleted' }, 409);
    db.prepare("UPDATE work_items SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), deleted_reason = ? WHERE id = ?").run(body.reason ?? null, item.id);
    return c.json({ deleted: true, id: item.id });
  });

  app.post('/api/v1/flow/:id/restore', (c) => {
    const item = db.prepare('SELECT id, deleted_at FROM work_items WHERE id = ?').get(c.req.param('id'));
    if (!item) return c.json({ error: 'not found' }, 404);
    if (!item.deleted_at) return c.json({ error: 'not deleted' }, 409);
    db.prepare('UPDATE work_items SET deleted_at = NULL, deleted_reason = NULL WHERE id = ?').run(item.id);
    return c.json({ restored: true, id: item.id });
  });

  // --- Backlog generation (spec §47–§50): decompose an initiative/epic/feature
  // into child backlog items. Deterministic rule templates are the baseline;
  // when a local model is installed, a free local-LLM pass suggests extra
  // items. Assistance is advisory and runs entirely on this machine ($0). ---
  const localAssist = async (prompt) => {
    const list = await new Promise((resolve) => {
      let p;
      try { p = spawn(OLLAMA_BIN, ['list'], { stdio: ['ignore', 'pipe', 'pipe'], env: OLLAMA_ENV }); } catch { return resolve(null); }
      let buf = '';
      p.stdout.on('data', (d) => { buf += d; });
      p.on('error', () => resolve(null));
      p.on('close', (code) => resolve(code === 0 ? buf : null));
      setTimeout(() => { try { p.kill(); } catch { /* gone */ } resolve(null); }, 8_000);
    });
    const model = list?.trim().split('\n').slice(1).filter(Boolean).map(l => l.split(/\s+/)[0])
      .find(n => n && !/^embed/i.test(n));
    if (!model) throw new Error('no local model installed');
    return await new Promise((resolve, reject) => {
      const p = spawn(OLLAMA_BIN, ['run', model, prompt], { stdio: ['ignore', 'pipe', 'pipe'], env: OLLAMA_ENV });
      let buf = '';
      p.stdout.on('data', (d) => { buf += d; });
      p.on('error', reject);
      p.on('close', (code) => (code === 0 ? resolve(buf) : reject(new Error(`ollama exited ${code}`))));
      setTimeout(() => { try { p.kill(); } catch { /* gone */ } reject(new Error('assist timed out')); }, 60_000);
    });
  };
  app.post('/api/v1/flow/:id/decompose', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const result = await decompose(db, c.req.param('id'), {
        assist: body.assist === false ? undefined : localAssist,
        maxChildren: body.maxChildren,
      });
      return c.json(result, result.skipped ? 200 : 201);
    } catch (err) {
      return c.json({ error: err.message }, /not found/.test(err.message) ? 404 : 400);
    }
  });

  // --- Open-source LLM discovery (spec §56–§67): live HuggingFace search with
  // hardware-fit comparison against THIS machine, eligibility gates, and
  // catalog ingest. Never estimates a benchmark score. ---
  app.post('/api/v1/models/discover', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const query = (body.query ?? '').trim();
    if (!query) return c.json({ error: 'query is required' }, 400);
    const device = { totalMemBytes: totalmem(), freeDiskBytes: statfsSync('/').free };
    let candidates;
    try {
      candidates = await searchHuggingFace({ query: `${query} gguf`, limit: Math.min(body.limit ?? 10, 25) });
    } catch (err) {
      return c.json({ error: `search failed: ${err.message}` }, 502);
    }
    const paramSize = (id) => {
      const m = id.match(/(\d+(?:\.\d+)?)\s*[x×]?\s*([0-9]+)?\s*b(?:illion)?(?:-|_|$|[a-zA-Z])/i) ?? id.match(/(\d+(?:\.\d+)?)b/i);
      return m ? parseFloat(m[1]) * (m[2] ? parseFloat(m[2]) : 1) : null;
    };
    const comparison = candidates.map((m) => {
      const paramsB = paramSize(m.identifier);
      // rough q4 weights estimate: ~0.56 bytes/param — fit is an estimate, labeled as such
      const weightsBytes = paramsB ? paramsB * 1e9 * 0.56 : null;
      const fit = weightsBytes ? assessHardwareFit({ weightsBytes, device }) : { fit: 'requires_benchmarking', reason: 'parameter size not detectable from the repo id' };
      const evaln = evaluateEligibility({
        provenanceUrl: m.officialUrl, license: m.license, commercialOk: m.license ? !/non.?commercial|cc-by-nc/i.test(m.license) : false,
        distributionSource: 'huggingface.co', scannedForCode: m.tags.includes('gguf'), hasPickle: m.tags.includes('pickle'),
        runtimeAvailable: true, hardwareFit: fit.fit, installAuthorized: false, budgetCents: 0,
      });
      return {
        identifier: m.identifier, publisher: m.publisher, license: m.license ?? 'unknown',
        officialUrl: m.officialUrl, paramsBillions: paramsB, estimatedWeightsGiB: weightsBytes ? Math.round(weightsBytes / 2 ** 30 * 10) / 10 : null,
        hardwareFit: fit.fit, hardwareReason: fit.reason,
        gatesPassed: evaln.gates.filter((g) => g.status === 'pass').length, gatesTotal: evaln.gates.length,
        blockedBy: evaln.gates.filter((g) => g.status === 'fail').map((g) => g.gate),
      };
    });
    const discovery = new DiscoveryService(db);
    const ing = discovery.ingest(candidates);
    return c.json({ comparison, ingested: ing, searchedAt: new Date().toISOString(), deviceGiB: Math.round(totalmem() / 2 ** 30) });
  });

  // --- Local model installs (spec §63): owner-confirmed in the UI, executed on
  // the owner behalf by the Control Center through the real ollama CLI. Jobs are
  // in-memory; progress is parsed from actual CLI output, never simulated. ---
  const installJobs = new Map();
  app.get('/api/v1/models/installed-local', async (c) => {
    const out = await new Promise((resolve) => {
      let settled = false;
      const done = (v) => { if (!settled) { settled = true; resolve(v); } };
      let p;
      try { p = spawn(OLLAMA_BIN, ['list'], { stdio: ['ignore', 'pipe', 'pipe'], env: OLLAMA_ENV }); } catch { return done(null); }
      let buf = '';
      p.stdout.on('data', (d) => { buf += d; });
      p.on('error', () => done(null));
      p.on('close', (code) => done(code === 0 ? buf : null));
      setTimeout(() => { try { p.kill(); } catch { /* already gone */ } done(null); }, 10_000);
    });
    if (out == null) return c.json({ installed: [], note: 'ollama CLI unavailable' });
    const installed = out.trim().split('\n').slice(1).filter(Boolean).map((line) => {
      const cols = line.split(/\s{2,}/);
      return { name: cols[0], size: cols[2] ?? null, modified: cols.slice(3).join(' ') || null };
    }).filter((m) => m.name);
    return c.json({ installed });
  });

  app.post('/api/v1/models/install', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const identifier = String(body.identifier ?? '').trim();
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(identifier)) return c.json({ error: 'identifier must look like publisher/repo' }, 400);
    for (const j of installJobs.values()) if (j.identifier === identifier && j.status === 'running') return c.json({ error: 'install already running for this model', jobId: j.id }, 409);
    const id = `inst_${randomUUID().slice(0, 8)}`;
    const job = { id, identifier, command: `ollama pull hf.co/${identifier}`, status: 'running', percent: 0, tail: '', startedAt: new Date().toISOString() };
    installJobs.set(id, job);
    const p = spawn(OLLAMA_BIN, ['pull', `hf.co/${identifier}`], { stdio: ['ignore', 'pipe', 'pipe'], env: OLLAMA_ENV });
    const onData = (d) => {
      const s = d.toString();
      job.tail = (job.tail + s).slice(-400);
      const m = [...s.matchAll(/(\d{1,3})%/g)].pop();
      if (m) job.percent = Math.min(100, parseInt(m[1], 10));
    };
    p.stdout.on('data', onData);
    p.stderr.on('data', onData);
    p.on('error', (err) => { job.status = 'failed'; job.tail = String(err); job.finishedAt = new Date().toISOString(); });
    p.on('close', (code) => { job.status = code === 0 ? 'done' : 'failed'; if (code === 0) job.percent = 100; job.finishedAt = new Date().toISOString(); });
    return c.json({ jobId: id, command: job.command }, 202);
  });

  app.get('/api/v1/models/install/:jobId', (c) => {
    const job = installJobs.get(c.req.param('jobId'));
    if (!job) return c.json({ error: 'unknown job' }, 404);
    return c.json(job);
  });

  // --- PWA (spec §127: installable, offline-capable shell) ---
  app.get('/manifest.webmanifest', (c) => c.json({
    name: brand.appName,
    short_name: brand.appName,
    description: brand.tagline,
    start_url: '/',
    display: 'standalone',
    background_color: brand.colors.light.background,
    theme_color: brand.colors.light.accent,
    icons: [
      { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
    ],
  }));

  app.get('/icon.svg', (c) => c.text(brand.logoSvg.replace(/^<svg/, `<svg xmlns="http://www.w3.org/2000/svg"`), 200, { 'content-type': 'image/svg+xml' }));

  app.get('/sw.js', (c) => c.text(`// Shall Control Center service worker — offline fallback, NETWORK-FIRST.
// The shell must never serve a stale UI: pages always try the network first and
// fall back to cache only when offline. Bump CACHE on every shell change.
const CACHE = 'shall-shell-v2';
const ASSETS = ['/manifest.webmanifest', '/icon.svg'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS))); self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.pathname.startsWith('/api/')) return; // API calls always live — never serve stale state
  e.respondWith(fetch(e.request).then((res) => {
    if (e.request.method === 'GET' && res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request).then((hit) => hit ?? caches.match('/'))));
});`, 200, { 'content-type': 'text/javascript' }));

  return { app, db, identity, policy, approvals, devices, agentOrg, brand, bootstrap };
}
