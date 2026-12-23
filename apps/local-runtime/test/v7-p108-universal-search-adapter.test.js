// V7.1 P1-02 — read-only SQLite -> authorized Universal Search adapter.
//
// Every test uses a real temp SQLite file with all 67 canonical migrations
// applied. No server, network, provider, owner data or production database is
// touched. The adapter is read-only; the "bytes unchanged" test hashes the
// SQLite file before and after adapter calls.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../../../packages/shall-store/src/migrate.js';
import {
  UNIVERSAL_SEARCH_CATEGORIES,
  UNIVERSAL_SEARCH_INDEX_SCHEMA,
  UNIVERSAL_SEARCH_SCHEMA,
} from '../../../packages/shall-product/src/universalSearch.js';
import {
  UNIVERSAL_SEARCH_ADAPTER_ACCESS_SCHEMA,
  UNIVERSAL_SEARCH_ADAPTER_INDEX_SCHEMA,
  UNIVERSAL_SEARCH_ADAPTER_LIMITATIONS,
  UNIVERSAL_SEARCH_ADAPTER_MISSING_CATEGORIES,
  UNIVERSAL_SEARCH_ADAPTER_PROVENANCE_SCHEMA,
  UNIVERSAL_SEARCH_ADAPTER_SCHEMA,
  UNIVERSAL_SEARCH_ADAPTER_SEARCH_SCHEMA,
  UNIVERSAL_SEARCH_ADAPTER_SOURCES_SCHEMA,
  UNIVERSAL_SEARCH_ADAPTER_VERSION,
  UniversalSearchAdapterError,
  buildUniversalSearchIndexFromSqlite,
  loadUniversalSearchSources,
  resolveUniversalSearchAccess,
  searchUniversalSearchFromSqlite,
} from '../src/universalSearchAdapter.js';

const WS = 'ws-1';
const OWNER = 'user-owner';
const MEMBER = 'user-member';
const NOW = '2026-12-23T00:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const DAY = 24 * 60 * 60 * 1000;
const iso = (offsetDays = 0) => new Date(NOW_MS + offsetDays * DAY).toISOString();
const LEDGER_TIME = iso(-10);

// Synthetic-only fixtures. The GitHub-like token is long enough for the pure
// core's redactor (20+) but shorter than the secret-scan rule (36+), so this
// file must still pass scripts/secret-scan.mjs.
const SECRET_GHP = 'ghp_W379SyntheticTokenABCDEFGH123';
const SECRET_PASSWORD = 'W379SyntheticPasswordSentinel';
const SECRETS = [
  SECRET_GHP,
  SECRET_PASSWORD,
  'W379RequiredCredentialSentinel',
  'W379OutputTextSentinel',
  'W379ErrorSentinel',
  'W379PluginConfigSentinel',
  'W379PathSentinel',
];

function tempDb(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w379-search-adapter-'));
  const path = join(dir, 'search.db');
  const db = new DatabaseSync(path);
  let migrations = 0;
  try {
    db.exec('PRAGMA journal_mode = WAL');
    migrations = migrate(db).length;
    // Return the temp file to the rollback journal so the byte comparison does
    // not race or depend on a -wal side file.
    db.exec('PRAGMA journal_mode = DELETE');
  } finally {
    db.close();
  }
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, path, migrations };
}

function withWriter(path, run) {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA foreign_keys = ON');
    return run(db);
  } finally {
    db.close();
  }
}

function insertUser(db, id, role) {
  db.prepare(
    'INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, 'tenant-1', `${id}@example.invalid`, id, role, 'active');
}

function addAccountMembership(db, userId, options = {}) {
  const orgId = options.orgId ?? 'org-1';
  const roles = options.roles ?? ['engineer'];
  const status = options.status ?? 'active';
  const revokedAt = options.revokedAt ?? null;
  const accountId = `acc_${userId}`;
  const membershipId = `mm_${userId}_${orgId}`;
  db.prepare(
    'INSERT INTO shall_accounts (id, user_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
  ).run(accountId, userId, options.accountStatus ?? 'active', iso(-20), iso(-20));
  db.prepare(
    `INSERT INTO shall_account_memberships
      (id, account_id, organization_id, status, created_at, updated_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(membershipId, accountId, orgId, status, iso(-20), iso(-20), revokedAt);
  for (const role of roles) {
    db.prepare(
      'INSERT INTO shall_account_membership_roles (membership_id, role, granted_at) VALUES (?, ?, ?)',
    ).run(membershipId, role, iso(-20));
    }
  return { accountId, membershipId };
}

function insertProject(db, options) {
  db.prepare(
    `INSERT INTO projects
      (id, workspace_id, name, product_name, description, kind, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    options.id,
    options.workspaceId ?? WS,
    options.name,
    options.productName ?? null,
    options.description ?? null,
    'existing',
    options.status ?? 'active',
    options.createdAt ?? iso(-5),
  );
}

function insertConversation(db, options) {
  db.prepare(
    `INSERT INTO conversations
      (id, project_id, title, archived, deleted_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    options.id,
    options.projectId ?? 'project-1',
    options.title ?? options.id,
    options.archived ?? 0,
    options.deletedAt ?? null,
    options.createdAt ?? iso(-5),
    options.updatedAt ?? iso(-1),
  );
}

function insertRepository(db, options) {
  db.prepare(
    `INSERT INTO repositories
      (id, project_id, provider, owner, name, url, default_branch, local_path, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    options.id,
    options.projectId ?? 'project-1',
    'github',
    'acme',
    options.name ?? 'atlas',
    'https://example.test/acme/atlas.git',
    'main',
    '/srv/private/W379PathSentinel/atlas',
    iso(-5),
  );
}

function insertPrompt(db, options) {
  db.prepare(
    `INSERT INTO prompt_runs
      (id, project_id, conversation_id, prompt_text, status, model, title, output_text, error, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    options.id,
    options.projectId ?? 'project-1',
    options.conversationId ?? null,
    options.promptText,
    options.status ?? 'completed',
    options.model ?? null,
    options.title ?? null,
    options.outputText ?? null,
    options.error ?? null,
    options.createdAt ?? iso(-2),
    options.updatedAt ?? iso(-1),
  );
}

function insertGoal(db, options) {
  const state = options.state ?? 'active';
  const createdAt = options.createdAt ?? iso(-3);
  const updatedAt = options.updatedAt ?? iso(-1);
  db.prepare(
    `INSERT INTO goals
      (id, owner_user_id, tenant_id, workspace_id, project_id, state, title,
       created_by, created_at, updated_at, archived_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    options.id,
    'user-owner',
    'tenant-1',
    options.workspaceId ?? WS,
    options.projectId === undefined ? 'project-1' : options.projectId,
    state,
    options.title,
    'user-owner',
    createdAt,
    updatedAt,
    options.archivedAt ?? null,
    options.deletedAt ?? null,
  );
  const content = {
    title: options.title,
    objective: options.objective ?? `${options.title} objective`,
    requiredCredentials: ['W379RequiredCredentialSentinel'],
    checkpoints: ['checkpoint'],
  };
  db.prepare(
    `INSERT INTO goal_revisions
      (id, goal_id, version, prev_hash, content_json, content_hash, change_summary, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    `rev-${options.id}`,
    options.id,
    1,
    null,
    JSON.stringify(content),
    'a'.repeat(64),
    'initial',
    'user-owner',
    createdAt,
  );
}

function insertMemory(db, options) {
  db.prepare(
    `INSERT INTO memory_entries
      (id, project_id, scope, scope_ref, title, content, kind, status, pinned, expires_at,
       created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    options.id,
    options.projectId ?? null,
    options.scope ?? 'workspace',
    options.scopeRef ?? null,
    options.title,
    options.content,
    options.kind ?? 'approved_preference',
    options.status ?? 'approved',
    options.pinned ?? 0,
    options.expiresAt ?? null,
    options.createdBy ?? 'user-owner',
    options.createdAt ?? iso(-5),
    options.updatedAt ?? iso(-1),
  );
}

function insertAttachment(db, options) {
  db.prepare(
    `INSERT INTO attachments
      (id, project_id, filename, mime, size_bytes, sha256, path, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    options.id,
    options.projectId ?? 'project-1',
    options.filename,
    options.mime ?? 'application/octet-stream',
    options.sizeBytes ?? 16,
    options.sha256 ?? 'b'.repeat(64),
    options.path ?? '/srv/private/W379PathSentinel/attachment',
    options.createdAt ?? iso(-2),
  );
}

function seedBaseline(db) {
  db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?, ?, ?)').run('tenant-1', 'tenant-one', 'Tenant One');
  db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)').run('org-1', 'tenant-1', 'Org One');
  db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)').run('org-2', 'tenant-1', 'Org Two');
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)').run(WS, 'org-1', 'Workspace One');
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)').run('ws-2', 'org-2', 'Workspace Two');
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)').run('ws-archived', 'org-1', 'Workspace Archived');

  insertUser(db, OWNER, 'org_owner');
  insertUser(db, MEMBER, 'engineer');
  insertUser(db, 'user-outsider', 'engineer');
  insertUser(db, 'user-revoked', 'engineer');
  insertUser(db, 'user-no-role', 'engineer');
  insertUser(db, 'user-org2', 'engineer');
  insertUser(db, 'user-legacy', 'engineer');

  addAccountMembership(db, OWNER, { roles: ['org_owner'] });
  addAccountMembership(db, MEMBER, { roles: ['engineer'] });
  addAccountMembership(db, 'user-outsider', { roles: [] });
  // Remove the membership row for the outsider: an active account is not enough.
  db.prepare('DELETE FROM shall_account_memberships WHERE account_id = ?').run('acc_user-outsider');
  addAccountMembership(db, 'user-revoked', { roles: ['engineer'], status: 'revoked', revokedAt: iso(-1) });
  addAccountMembership(db, 'user-no-role', { roles: [] });
  addAccountMembership(db, 'user-org2', { orgId: 'org-2', roles: ['engineer'] });
  // Legacy org_members only — no account/membership row. The adapter must not
  // fall back to this legacy table.
  db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?, ?, ?)').run('org-1', 'user-legacy', 'engineer');

  insertProject(db, {
    id: 'project-1',
    name: 'Atlas Invoice Manager',
    productName: 'Atlas',
    description: 'Quarterly invoice reconciliation and billing workspace',
  });
  insertProject(db, {
    id: 'project-archived',
    name: 'Zombie Invoice Archive',
    description: 'zombie archived project',
    status: 'archived',
  });
  insertProject(db, {
    id: 'project-2',
    workspaceId: 'ws-2',
    name: 'Zombie Other Workspace Invoice',
    description: 'zombie other workspace project',
  });

  insertConversation(db, { id: 'conv-active', title: 'Active invoice chat', archived: 0 });
  insertConversation(db, { id: 'conv-archived', title: 'Archived invoice chat', archived: 1 });
  insertRepository(db, { id: 'repo-1' });

  insertPrompt(db, {
    id: 'pr-owner',
    title: 'Invoice reconciliation prompt',
    promptText: 'Prepare the quarterly invoice reconciliation for the finance team.',
    model: 'model-invoice',
    outputText: 'W379OutputTextSentinel output text',
    error: 'W379ErrorSentinel error text',
    createdAt: iso(-2),
    updatedAt: iso(-1),
  });
  insertPrompt(db, {
    id: 'pr-ar',
    title: 'معالجة الفَاتُورَة الشهرية',
    promptText: 'راجع الفاتورة الشهرية قبل الإرسال.',
    createdAt: iso(-2),
    updatedAt: iso(-1),
  });
  insertPrompt(db, {
    id: 'pr-old',
    title: 'Legacy invoice ledger',
    promptText: 'Old invoice archival note.',
    createdAt: iso(-60),
    updatedAt: iso(-60),
  });
  insertPrompt(db, {
    id: 'pr-archived-conv',
    conversationId: 'conv-archived',
    title: 'Zombie archived conversation prompt',
    promptText: 'zombie archived conversation prompt',
  });
  insertPrompt(db, {
    id: 'pr-archived-project',
    projectId: 'project-archived',
    title: 'Zombie archived project prompt',
    promptText: 'zombie archived project prompt',
  });
  insertPrompt(db, {
    id: 'pr-secret',
    title: 'Secret handling prompt',
    promptText: `Reconcile invoice with password=${SECRET_PASSWORD}`,
    createdAt: iso(-1),
    updatedAt: iso(-1),
  });
  insertPrompt(db, {
    id: 'pr-other-workspace',
    projectId: 'project-2',
    title: 'Zombie other workspace prompt',
    promptText: 'zombie other workspace prompt',
  });

  insertGoal(db, {
    id: 'goal-active',
    title: 'Launch invoice automation',
    objective: 'Automate the quarterly invoice review for the finance team.',
    createdAt: iso(-3),
    updatedAt: iso(-1),
  });
  insertGoal(db, {
    id: 'goal-secret',
    title: 'Credential rotation goal',
    objective: `Rotate invoice credentials password=${SECRET_PASSWORD}`,
    createdAt: iso(-2),
    updatedAt: iso(-1),
  });
  insertGoal(db, {
    id: 'goal-deleted',
    title: 'Zombie deleted goal',
    state: 'deleted',
    deletedAt: iso(-1),
    objective: 'zombie deleted objective',
  });
  insertGoal(db, {
    id: 'goal-archived',
    title: 'Zombie archived goal',
    state: 'archived',
    archivedAt: iso(-1),
    objective: 'zombie archived objective',
  });
  insertGoal(db, {
    id: 'goal-archived-project',
    title: 'Zombie goal in archived project',
    projectId: 'project-archived',
    objective: 'zombie archived project objective',
  });
  insertGoal(db, {
    id: 'goal-other',
    title: 'Zombie other workspace goal',
    workspaceId: 'ws-2',
    projectId: 'project-2',
    objective: 'zombie other workspace objective',
  });

  insertMemory(db, {
    id: 'mem-personal-owner',
    scope: 'personal',
    title: 'Owner private invoice preference',
    content: 'ownerprivateinvoice keep the invoice reminder personal',
    createdBy: OWNER,
    pinned: 1,
  });
  insertMemory(db, {
    id: 'mem-personal-member',
    scope: 'personal',
    title: 'Member private invoice note',
    content: 'memberprivateinvoice only for the member',
    createdBy: MEMBER,
  });
  insertMemory(db, {
    id: 'mem-workspace',
    scope: 'workspace',
    scopeRef: WS,
    title: 'Workspace invoice approval rule',
    content: 'Workspace invoice requests need approval.',
  });
  insertMemory(db, {
    id: 'mem-org',
    scope: 'organization',
    scopeRef: 'org-1',
    title: 'Organization invoice policy',
    content: 'Organization invoice policy text.',
  });
  insertMemory(db, {
    id: 'mem-project',
    scope: 'project',
    scopeRef: 'project-1',
    projectId: 'project-1',
    title: 'Project invoice glossary',
    content: 'Project invoice glossary body.',
  });
  insertMemory(db, {
    id: 'mem-repo',
    scope: 'repository',
    scopeRef: 'repo-1',
    projectId: 'project-1',
    title: 'Repository invoice convention',
    content: 'Repository invoice convention body.',
  });
  insertMemory(db, {
    id: 'mem-conv',
    scope: 'conversation',
    scopeRef: 'conv-active',
    title: 'Conversation invoice note',
    content: 'Conversation invoice note body.',
  });
  insertMemory(db, {
    id: 'mem-ar',
    scope: 'workspace',
    scopeRef: WS,
    title: 'الفَاتُورَةُ الضريبية',
    content: 'راجع الفاتورة الشهرية قبل الإرسال.',
    kind: 'historical_observation',
  });
  insertMemory(db, {
    id: 'mem-secret',
    scope: 'personal',
    title: 'Credential note for invoice service',
    content: `Use password=${SECRET_PASSWORD} and token ${SECRET_GHP} during invoice reconciliation.`,
    createdBy: OWNER,
  });
  insertMemory(db, {
    id: 'mem-deleted',
    title: 'Zombie deleted memory',
    content: 'zombie deleted memory content',
    status: 'deleted',
  });
  insertMemory(db, {
    id: 'mem-rejected',
    title: 'Zombie rejected memory',
    content: 'zombie rejected memory content',
    status: 'rejected',
  });
  insertMemory(db, {
    id: 'mem-expired',
    title: 'Zombie expired memory',
    content: 'zombie expired memory content',
    expiresAt: iso(-1),
  });
  insertMemory(db, {
    id: 'mem-proposed',
    title: 'Zombie proposed memory',
    content: 'zombie proposed memory content',
    status: 'proposed',
  });
  insertMemory(db, {
    id: 'mem-legacy',
    scope: 'personal',
    title: 'Zombie legacy owner memory',
    content: 'zombie legacy owner memory content',
    createdBy: 'owner',
  });
  insertMemory(db, {
    id: 'mem-dangling',
    scope: 'workspace',
    scopeRef: null,
    title: 'Zombie unpinned scope memory',
    content: 'zombie unpinned scope memory content',
  });
  insertMemory(db, {
    id: 'mem-dangling-project',
    scope: 'project',
    scopeRef: 'project-missing',
    title: 'Zombie dangling project memory',
    content: 'zombie dangling project memory content',
  });
  insertMemory(db, {
    id: 'mem-other-workspace',
    scope: 'workspace',
    scopeRef: 'ws-2',
    title: 'Zombie other workspace memory',
    content: 'zombie other workspace memory content',
  });
  insertMemory(db, {
    id: 'mem-archived-project',
    scope: 'project',
    scopeRef: 'project-archived',
    projectId: 'project-archived',
    title: 'Zombie archived project memory',
    content: 'zombie archived project memory content',
  });

  insertAttachment(db, {
    id: 'att-invoice',
    filename: 'invoice-export-2026.csv',
    mime: 'text/csv',
    sizeBytes: 2048,
    sha256: 'b'.repeat(64),
    path: '/srv/private/W379PathSentinel/invoice-export-2026.csv',
    createdAt: iso(-2),
  });
  insertAttachment(db, {
    id: 'att-archived',
    projectId: 'project-archived',
    filename: 'zombie-archived-file.txt',
    mime: 'text/plain',
    sha256: 'c'.repeat(64),
    path: '/srv/private/W379PathSentinel/zombie-archived-file.txt',
  });
  insertAttachment(db, {
    id: 'att-other',
    projectId: 'project-2',
    filename: 'zombie-other-file.txt',
    mime: 'text/plain',
    sha256: 'd'.repeat(64),
    path: '/srv/private/W379PathSentinel/zombie-other-file.txt',
  });

  db.prepare(
    `INSERT INTO plugins
      (id, name, description, type, publisher, installed_version, enabled, state, config_json, manifest_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    'plugin-invoice',
    'Invoice Plugin',
    'invoice helper plugin',
    'tool',
    'acme',
    '1.0.0',
    1,
    'enabled',
    JSON.stringify({ apiKey: 'W379PluginConfigSentinel' }),
    '{}',
    iso(-20),
    iso(-20),
  );
}

function fixture(t) {
  const created = tempDb(t);
  withWriter(created.path, (db) => seedBaseline(db));
  return created;
}

function search(path, overrides = {}) {
  return searchUniversalSearchFromSqlite(path, {
    userId: OWNER,
    workspaceId: WS,
    query: 'invoice',
    now: NOW,
    limit: 100,
    ...overrides,
  });
}

function idsOf(result) {
  return new Set(result.results.map((row) => row.id));
}

function normalizedSql(call) {
  return call.sql.replace(/\s+/g, ' ');
}

function recordingDb(db) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      const statement = db.prepare(sql);
      return {
        all(...params) {
          calls.push({ sql, params });
          return statement.all(...params);
        },
        get(...params) {
          calls.push({ sql, params });
          return statement.get(...params);
        },
      };
    },
  };
}

test('fixture uses all 67 real migrations and adapter exports are versioned', (t) => {
  const created = tempDb(t);
  assert.equal(created.migrations, 67);
  const db = new DatabaseSync(created.path, { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 67);
  } finally {
    db.close();
  }
  assert.equal(UNIVERSAL_SEARCH_ADAPTER_VERSION, 1);
  assert.equal(UNIVERSAL_SEARCH_ADAPTER_SCHEMA, 'shall.universalSearchAdapter.v1');
  assert.equal(UNIVERSAL_SEARCH_ADAPTER_ACCESS_SCHEMA, 'shall.universalSearchAdapter.access.v1');
  assert.equal(UNIVERSAL_SEARCH_ADAPTER_PROVENANCE_SCHEMA, 'shall.universalSearchAdapter.provenance.v1');
  assert.equal(UNIVERSAL_SEARCH_ADAPTER_SOURCES_SCHEMA, 'shall.universalSearchAdapter.sources.v1');
  assert.equal(UNIVERSAL_SEARCH_ADAPTER_INDEX_SCHEMA, 'shall.universalSearchAdapter.index.v1');
  assert.equal(UNIVERSAL_SEARCH_ADAPTER_SEARCH_SCHEMA, 'shall.universalSearchAdapter.search.v1');
  assert.deepEqual([...UNIVERSAL_SEARCH_ADAPTER_MISSING_CATEGORIES], ['chats', 'templates', 'plugins']);
  assert.ok(UNIVERSAL_SEARCH_ADAPTER_LIMITATIONS.length >= 10);
  assert.equal(Object.isFrozen(UNIVERSAL_SEARCH_ADAPTER_LIMITATIONS), true);
});

test('owner finds own workspace data in English with snippets, groups and injected timestamps', (t) => {
  const created = fixture(t);
  const bundle = search(created.path);
  assert.equal(bundle.allowed, true);
  assert.equal(bundle.access.allowed, true);
  assert.equal(bundle.access.basis, 'verified-membership');
  assert.equal(bundle.access.reason, 'allowed');
  assert.equal(bundle.access.verifiedMembership, true);
  assert.deepEqual(bundle.access.roles, ['org_owner']);
  assert.equal(bundle.access.readAllowed, true);
  assert.equal(bundle.access.workspaceLifecycle, 'active');
  assert.equal(bundle.result.schema, UNIVERSAL_SEARCH_SCHEMA);
  assert.equal(bundle.index.schema, UNIVERSAL_SEARCH_INDEX_SCHEMA);
  assert.equal(bundle.result.userId, OWNER);
  assert.equal(bundle.result.workspaceId, WS);
  assert.equal(bundle.index.userId, OWNER);
  assert.equal(bundle.index.workspaceId, WS);
  assert.equal(bundle.result.denied, false);
  assert.equal(bundle.result.generatedAt, NOW);
  assert.equal(bundle.index.builtAt, NOW);
  assert.equal(bundle.provenance.generatedAt, NOW);

  const ids = idsOf(bundle.result);
  for (const id of [
    'project-1', 'pr-owner', 'pr-old', 'pr-secret',
    'goal-active', 'goal-secret',
    'mem-personal-owner', 'mem-workspace', 'mem-org', 'mem-project', 'mem-repo', 'mem-conv',
    'mem-secret', 'att-invoice',
  ]) {
    assert.ok(ids.has(id), `expected authorized result ${id}`);
  }
  const categories = new Set(bundle.result.results.map((row) => row.category));
  for (const category of ['projects', 'prompts', 'tasks', 'memory', 'files']) {
    assert.ok(categories.has(category), `expected category ${category}`);
  }
  assert.ok(bundle.result.total > 0);
  assert.equal(bundle.result.returned, bundle.result.results.length);
  assert.equal(bundle.result.hasMore, false);
  assert.ok(bundle.result.groups.length > 0);
  for (const group of bundle.result.groups) {
    assert.deepEqual(group.labels, { en: group.labels.en, ar: group.labels.ar });
    assert.ok(group.count >= 1);
  }

  const prompt = bundle.result.results.find((row) => row.id === 'pr-owner');
  assert.equal(prompt.snippet.field, 'body');
  assert.match(prompt.snippet.text, /invoice/i);
  assert.ok(prompt.snippet.highlights.length > 0);
  for (const highlight of prompt.snippet.highlights) {
    assert.ok(highlight.start >= 0 && highlight.end <= prompt.snippet.text.length);
    assert.ok(highlight.end > highlight.start);
    assert.ok(prompt.snippet.text.slice(highlight.start, highlight.end).length > 0);
  }
  assert.ok(prompt.highlights.length > 0);
  for (const highlight of prompt.highlights) {
    assert.ok(prompt.title.slice(highlight.start, highlight.end).toLowerCase() === 'invoice');
  }

  const goal = bundle.result.results.find((row) => row.id === 'goal-active');
  assert.equal(goal.category, 'tasks');
  assert.equal(goal.type, 'goal');
  assert.equal(goal.snippet.field, 'body');
  assert.match(goal.snippet.text, /invoice/i);

  const file = bundle.result.results.find((row) => row.id === 'att-invoice');
  assert.equal(file.category, 'files');
  assert.equal(file.type, 'file');
  assert.equal(file.mimeType, 'text/csv');
  assert.equal(file.extension, 'csv');
  assert.equal(Object.prototype.hasOwnProperty.call(file, 'path'), false);

  assert.equal(bundle.provenance.schema, UNIVERSAL_SEARCH_ADAPTER_PROVENANCE_SCHEMA);
  for (const category of UNIVERSAL_SEARCH_CATEGORIES) {
    assert.equal(bundle.provenance.categories[category].count, bundle.index.counts[category]);
  }
  assert.equal(bundle.provenance.indexed, bundle.index.recordCount);
});

test('Arabic queries match diacritic-folded authorized memory and prompt titles', (t) => {
  const created = fixture(t);
  const query = 'الفَاتُورَة';
  const bundle = search(created.path, { query });
  assert.equal(bundle.allowed, true);
  const ids = idsOf(bundle.result);
  assert.ok(ids.has('mem-ar'));
  assert.ok(ids.has('pr-ar'));
  assert.ok(bundle.result.results.some((row) => row.category === 'memory' && row.id === 'mem-ar'));
  const memory = bundle.result.results.find((row) => row.id === 'mem-ar');
  assert.equal(memory.title, 'الفَاتُورَةُ الضريبية');
  assert.ok(memory.snippet.text.length > 0);
  assert.ok(memory.snippet.highlights.length > 0);

  // A plain (non-diacritic) query finds the diacritic title too.
  const plain = search(created.path, { query: 'الفاتورة' });
  assert.ok(idsOf(plain.result).has('mem-ar'));
  assert.ok(idsOf(plain.result).has('pr-ar'));
});

test('second nonowner without an active membership is denied before any record content is read', (t) => {
  const created = fixture(t);
  const ro = new DatabaseSync(created.path, { readOnly: true });
  let loaded;
  try {
    const recorder = recordingDb(ro);
    loaded = loadUniversalSearchSources(recorder, { userId: 'user-outsider', workspaceId: WS, now: NOW });
    assert.equal(loaded.access.allowed, false);
    assert.equal(loaded.access.reason, 'membership-missing');
    assert.equal(loaded.records.length, 0);
    assert.equal(loaded.provenance.indexed, 0);
    for (const category of UNIVERSAL_SEARCH_CATEGORIES) {
      assert.equal(loaded.provenance.categories[category].count, 0);
    }
    const recordTablePattern = /\b(?:projects|prompt_runs|goals|memory_entries|attachments|plugins|conversations|repositories)\b/i;
    const readsRecordTable = recorder.calls.some((call) => recordTablePattern.test(call.sql));
    assert.equal(readsRecordTable, false, 'denied access must not query record tables');
    assert.ok(recorder.calls.length > 0, 'access tables were consulted');
    assert.ok(recorder.calls.every((call) => /^\s*SELECT\b/i.test(call.sql)), 'only SELECT statements');
  } finally {
    ro.close();
  }

  const bundle = search(created.path, { userId: 'user-outsider' });
  assert.equal(bundle.allowed, false);
  assert.equal(bundle.access.allowed, false);
  assert.equal(bundle.index.recordCount, 0);
  assert.equal(bundle.result.total, 0);
  assert.equal(bundle.result.returned, 0);
  assert.equal(bundle.result.empty, true);
  assert.equal(bundle.provenance.indexed, 0);
  const json = JSON.stringify(bundle);
  for (const sentinel of [
    'Atlas Invoice Manager',
    'Workspace invoice approval rule',
    'invoice-export-2026.csv',
    'pr-owner',
    'goal-active',
    'ownerprivateinvoice',
  ]) {
    assert.equal(json.includes(sentinel), false, `denied result leaked ${sentinel}`);
  }
});

test('access denial reasons cover missing account, revoked membership, no read role and wrong organization', (t) => {
  const created = fixture(t);
  const cases = [
    ['user-outsider', 'membership-missing'],
    ['user-org2', 'membership-missing'],
    ['user-legacy', 'account-missing'],
    ['user-revoked', 'membership-inactive'],
    ['user-no-role', 'role-not-allowed'],
    ['user-missing', 'user-not-found'],
  ];
  const ro = new DatabaseSync(created.path, { readOnly: true });
  try {
    for (const [userId, reason] of cases) {
      const access = resolveUniversalSearchAccess(ro, { userId, workspaceId: WS });
      assert.equal(access.allowed, false, `${userId} must be denied`);
      assert.equal(access.reason, reason, `${userId} reason`);
      assert.equal(access.basis, null);
      assert.equal(access.verifiedMembership, false);
    }
  } finally {
    ro.close();
  }
});

test('body-supplied roles/owners/records are rejected; accountId must match the persisted account', (t) => {
  const created = fixture(t);
  for (const extra of [
    { role: 'org_owner' },
    { roles: ['org_owner'] },
    { isOwner: true },
    { ownerId: OWNER },
    { tenantId: 'tenant-1' },
    { workspaceMembers: ['user-outsider'] },
    { records: [] },
  ]) {
    assert.throws(
      () => search(created.path, { userId: 'user-outsider', ...extra }),
      (error) => error instanceof UniversalSearchAdapterError
        && error.code === 'universalSearchAdapter/invalid-options',
      `expected unknown option rejection for ${Object.keys(extra)[0]}`,
    );
  }
  assert.throws(
    () => search(created.path, { userId: { id: OWNER, roles: ['org_owner'] } }),
    (error) => error instanceof UniversalSearchAdapterError && error.code === 'universalSearchAdapter/invalid-user',
  );

  const mismatch = search(created.path, { accountId: 'acc_user-member' });
  assert.equal(mismatch.allowed, false);
  assert.equal(mismatch.access.reason, 'account-mismatch');
  const match = search(created.path, { accountId: `acc_${OWNER}` });
  assert.equal(match.allowed, true);
  assert.equal(match.access.accountId, `acc_${OWNER}`);

  // Adding a legacy org_members row does not turn into an authorization grant.
  const ro = new DatabaseSync(created.path, { readOnly: true });
  try {
    const legacy = resolveUniversalSearchAccess(ro, { userId: 'user-legacy', workspaceId: WS });
    assert.equal(legacy.allowed, false);
    assert.equal(legacy.reason, 'account-missing');
  } finally {
    ro.close();
  }
});

test('a second active member sees shared workspace data but never the owner personal memory', (t) => {
  const created = fixture(t);
  const bundle = search(created.path, { userId: MEMBER });
  assert.equal(bundle.allowed, true);
  assert.equal(bundle.access.userId, MEMBER);
  assert.deepEqual(bundle.access.roles, ['engineer']);
  const ids = idsOf(bundle.result);
  for (const id of [
    'project-1', 'pr-owner', 'goal-active', 'mem-workspace', 'mem-org',
    'mem-project', 'mem-repo', 'mem-conv', 'mem-personal-member', 'att-invoice',
  ]) {
    assert.ok(ids.has(id), `member should see shared record ${id}`);
  }
  for (const id of ['mem-personal-owner', 'mem-secret', 'mem-legacy', 'mem-dangling']) {
    assert.equal(ids.has(id), false, `member must not see ${id}`);
  }
  const json = JSON.stringify(bundle);
  for (const sentinel of ['ownerprivateinvoice', 'Owner private invoice preference', SECRET_GHP, SECRET_PASSWORD]) {
    assert.equal(json.includes(sentinel), false, `member result leaked ${sentinel}`);
  }
  assert.equal(bundle.index.vocabulary.includes('ownerprivateinvoice'), false);

  // And the owner does not see the member's private personal memory.
  const ownerIds = idsOf(search(created.path).result);
  assert.ok(ownerIds.has('mem-personal-owner'));
  assert.equal(ownerIds.has('mem-personal-member'), false);
  assert.equal(JSON.stringify(search(created.path)).includes('memberprivateinvoice'), false);
});

test('deleted, archived, expired, proposed and unknown-ownership records are excluded before content', (t) => {
  const created = fixture(t);
  const zombie = search(created.path, { query: 'zombie' });
  assert.equal(zombie.allowed, true);
  assert.equal(zombie.result.total, 0);
  assert.equal(zombie.result.returned, 0);
  assert.equal(zombie.index.recordCount > 0, true);
  const serialized = JSON.stringify(zombie);
  assert.equal(JSON.stringify(zombie.result.results), '[]');
  assert.equal(JSON.stringify(zombie.index.entries).includes('zombie'), false);
  for (const id of [
    'goal-deleted', 'goal-archived', 'goal-archived-project', 'goal-other',
    'pr-archived-conv', 'pr-archived-project', 'pr-other-workspace',
    'mem-deleted', 'mem-rejected', 'mem-expired', 'mem-proposed',
    'mem-legacy', 'mem-dangling', 'mem-dangling-project',
    'mem-other-workspace', 'mem-archived-project',
    'att-archived', 'att-other', 'project-archived', 'project-2',
  ]) {
    assert.equal(serialized.includes(`"${id}"`), false, `excluded id leaked: ${id}`);
  }
  assert.equal(zombie.index.vocabulary.includes('zombie'), false);

  // Only the authorized content-id SELECTs are issued; excluded ids never reach them.
  const ro = new DatabaseSync(created.path, { readOnly: true });
  let loaded;
  try {
    const recorder = recordingDb(ro);
    loaded = loadUniversalSearchSources(recorder, { userId: OWNER, workspaceId: WS, now: NOW });
    assert.equal(loaded.access.allowed, true);
    const contentCalls = recorder.calls.filter((call) => /\b(?:title|content|prompt_text|filename|description|name)\b/i.test(call.sql));
    assert.ok(contentCalls.length > 0);
    const memoryContent = recorder.calls.find((call) => /SELECT id, title, content FROM memory_entries/.test(normalizedSql(call)));
    assert.ok(memoryContent, 'memory content SELECT was issued for authorized rows');
    const memoryIds = new Set(JSON.parse(memoryContent.params[0]));
    for (const id of [
      'mem-deleted', 'mem-rejected', 'mem-expired', 'mem-proposed', 'mem-legacy',
      'mem-dangling', 'mem-dangling-project', 'mem-other-workspace', 'mem-archived-project',
      'mem-personal-member',
    ]) {
      assert.equal(memoryIds.has(id), false, `excluded memory id reached content SELECT: ${id}`);
    }
    assert.ok(memoryIds.has('mem-personal-owner'));
    assert.ok(memoryIds.has('mem-workspace'));

    const promptContent = recorder.calls.find((call) => /SELECT id, title, prompt_text, model FROM prompt_runs/.test(normalizedSql(call)));
    assert.ok(promptContent);
    const promptIds = new Set(JSON.parse(promptContent.params[0]));
    for (const id of ['pr-archived-conv', 'pr-archived-project', 'pr-other-workspace']) {
      assert.equal(promptIds.has(id), false, `excluded prompt reached content SELECT: ${id}`);
    }
    assert.ok(promptIds.has('pr-owner'));

    const goalContent = recorder.calls.find((call) => /SELECT id, title FROM goals/.test(normalizedSql(call)));
    assert.ok(goalContent);
    const goalIds = new Set(JSON.parse(goalContent.params[0]));
    for (const id of ['goal-deleted', 'goal-archived', 'goal-archived-project', 'goal-other']) {
      assert.equal(goalIds.has(id), false, `excluded goal reached content SELECT: ${id}`);
    }
    assert.ok(goalIds.has('goal-active'));

    const projectContent = recorder.calls.find((call) => /SELECT id, name, product_name, description, created_at FROM projects/.test(normalizedSql(call)));
    assert.ok(projectContent);
    assert.deepEqual(JSON.parse(projectContent.params[0]), ['project-1']);
    const attachmentContent = recorder.calls.find((call) => /SELECT id, filename, mime FROM attachments/.test(normalizedSql(call)));
    assert.ok(attachmentContent);
    assert.deepEqual(JSON.parse(attachmentContent.params[0]), ['att-invoice']);
    for (const call of recorder.calls) {
      assert.ok(/^\s*SELECT\b/i.test(call.sql), 'adapter only prepares SELECT statements');
    }
  } finally {
    ro.close();
  }
});

test('revoking membership or removing the read role takes effect on the very next call', (t) => {
  const created = fixture(t);
  assert.equal(search(created.path, { userId: MEMBER }).allowed, true);

  withWriter(created.path, (db) => {
    db.prepare(
      "UPDATE shall_account_memberships SET status = 'revoked', revoked_at = ? WHERE account_id = ? AND organization_id = ?",
    ).run(iso(0), `acc_${MEMBER}`, 'org-1');
  });
  let bundle = search(created.path, { userId: MEMBER });
  assert.equal(bundle.allowed, false);
  assert.equal(bundle.access.reason, 'membership-inactive');
  assert.equal(bundle.result.total, 0);

  // A stale revoked_at with status active still denies.
  withWriter(created.path, (db) => {
    db.prepare(
      "UPDATE shall_account_memberships SET status = 'active', revoked_at = ? WHERE account_id = ? AND organization_id = ?",
    ).run(iso(0), `acc_${MEMBER}`, 'org-1');
  });
  bundle = search(created.path, { userId: MEMBER });
  assert.equal(bundle.allowed, false);
  assert.equal(bundle.access.reason, 'membership-revoked');

  // Restoring the membership but removing the role still fails closed.
  withWriter(created.path, (db) => {
    db.prepare(
      "UPDATE shall_account_memberships SET revoked_at = NULL WHERE account_id = ? AND organization_id = ?",
    ).run(`acc_${MEMBER}`, 'org-1');
    db.prepare('DELETE FROM shall_account_membership_roles WHERE membership_id = ?')
      .run(`mm_${MEMBER}_org-1`);
  });
  bundle = search(created.path, { userId: MEMBER });
  assert.equal(bundle.allowed, false);
  assert.equal(bundle.access.reason, 'role-not-allowed');
  assert.equal(bundle.index.recordCount, 0);
  assert.equal(bundle.result.total, 0);
});

test('workspace archive markers are honoured and corrupt lifecycle state fails closed', (t) => {
  const created = fixture(t);
  withWriter(created.path, (db) => {
    db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)').run(
      'workspace_lifecycle_v1',
      JSON.stringify({
        version: 1,
        defaultsByOrg: {},
        archived: {
          'ws-archived': { archivedAt: iso(0), archivedBy: OWNER },
        },
      }),
      iso(0),
    );
  });
  assert.equal(search(created.path).allowed, true);
  const archived = search(created.path, { workspaceId: 'ws-archived' });
  assert.equal(archived.allowed, false);
  assert.equal(archived.access.reason, 'workspace-archived');
  assert.equal(archived.access.workspaceLifecycle, 'archived');
  assert.equal(archived.result.total, 0);

  withWriter(created.path, (db) => {
    db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run('{not valid json', 'workspace_lifecycle_v1');
  });
  const corrupt = search(created.path);
  assert.equal(corrupt.allowed, false);
  assert.equal(corrupt.access.reason, 'workspace-lifecycle-invalid');
  assert.equal(corrupt.access.workspaceLifecycle, 'invalid');
  assert.equal(corrupt.index.recordCount, 0);
  assert.equal(corrupt.result.total, 0);

  withWriter(created.path, (db) => {
    db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(JSON.stringify({ version: 1, defaultsByOrg: {}, archived: [] }), 'workspace_lifecycle_v1');
  });
  const wrongShape = search(created.path);
  assert.equal(wrongShape.allowed, false);
  assert.equal(wrongShape.access.reason, 'workspace-lifecycle-invalid');
});

test('secret-like text is redacted and credential/output/plugin/path fields never enter the index or results', (t) => {
  const created = fixture(t);
  const bundle = search(created.path);
  assert.equal(bundle.allowed, true);
  const serialized = JSON.stringify({ result: bundle.result, index: bundle.index, provenance: bundle.provenance });
  for (const secret of SECRETS) {
    assert.equal(serialized.includes(secret), false, `raw secret or field leaked: ${secret}`);
  }
  assert.equal(serialized.includes('W379OutputTextSentinel'), false);
  assert.equal(serialized.includes('W379ErrorSentinel'), false);
  assert.equal(serialized.includes('W379PluginConfigSentinel'), false);

  const memory = bundle.result.results.find((row) => row.id === 'mem-secret');
  assert.ok(memory);
  assert.match(memory.snippet.text, /\[redacted\]/);
  assert.equal(memory.snippet.text.includes(SECRET_GHP), false);
  assert.equal(memory.snippet.text.includes(SECRET_PASSWORD), false);

  const prompt = bundle.result.results.find((row) => row.id === 'pr-secret');
  assert.ok(prompt);
  assert.match(prompt.snippet.text, /\[redacted\]/);
  assert.equal(prompt.snippet.text.includes(SECRET_PASSWORD), false);

  const goal = bundle.result.results.find((row) => row.id === 'goal-secret');
  assert.ok(goal);
  assert.match(goal.snippet.text, /\[redacted\]/);
  assert.equal(goal.snippet.text.includes(SECRET_PASSWORD), false);

  const indexedText = JSON.stringify(bundle.index.entries);
  assert.match(indexedText, /\[redacted\]/);
  assert.equal(indexedText.includes('W379RequiredCredentialSentinel'), false);
  assert.equal(indexedText.includes('W379PathSentinel'), false);
  assert.equal(JSON.stringify(bundle.result).includes('W379PathSentinel'), false);
});

test('SQLite file bytes and attachment hash/size rows are unchanged by read-only adapter calls', (t) => {
  const created = fixture(t);
  const before = readFileSync(created.path);
  const beforeHash = createHash('sha256').update(before).digest('hex');
  const beforeSize = before.length;
  assert.equal(readdirSync(created.dir).includes('search.db'), true);

  const searched = search(created.path);
  assert.equal(searched.allowed, true);
  const built = buildUniversalSearchIndexFromSqlite(created.path, {
    userId: OWNER, workspaceId: WS, now: NOW,
  });
  assert.equal(built.allowed, true);
  assert.equal(built.index.recordCount, searched.index.recordCount);
  const sourceHandle = new DatabaseSync(created.path, { readOnly: true });
  try {
    const sources = loadUniversalSearchSources(
      sourceHandle,
      { userId: OWNER, workspaceId: WS, now: NOW },
    );
    assert.ok(sources.records.length > 0);
  } finally {
    sourceHandle.close();
  }

  const after = readFileSync(created.path);
  assert.equal(after.length, beforeSize);
  assert.equal(createHash('sha256').update(after).digest('hex'), beforeHash);
  assert.deepEqual(readdirSync(created.dir).sort(), ['search.db']);

  const ro = new DatabaseSync(created.path, { readOnly: true });
  try {
    const att = ro.prepare('SELECT sha256, size_bytes, path FROM attachments WHERE id = ?').get('att-invoice');
    assert.equal(att.sha256, 'b'.repeat(64));
    assert.equal(att.size_bytes, 2048);
    assert.equal(att.path, '/srv/private/W379PathSentinel/invoice-export-2026.csv');
    assert.equal(ro.prepare('SELECT COUNT(*) AS c FROM memory_entries').get().c, 18);
  } finally {
    ro.close();
  }
});

test('injected now is required, clock is called once, and time filters use the injected instant', (t) => {
  const created = fixture(t);
  assert.throws(
    () => searchUniversalSearchFromSqlite(created.path, { userId: OWNER, workspaceId: WS, query: 'invoice' }),
    (error) => error.code === 'universalSearchAdapter/invalid-clock',
  );
  assert.throws(
    () => search(created.path, { now: NOW, clock: () => NOW }),
    (error) => error.code === 'universalSearchAdapter/invalid-clock',
  );
  assert.throws(
    () => search(created.path, { now: 'definitely-not-an-instant' }),
    (error) => error.code === 'universalSearchAdapter/invalid-clock',
  );

  const oldOutside = search(created.path, { query: 'ledger', updatedWithinDays: 7 });
  assert.equal(oldOutside.result.total, 0);
  const oldInside = search(created.path, { query: 'ledger', updatedWithinDays: 90 });
  assert.ok(idsOf(oldInside.result).has('pr-old'));
  assert.equal(oldInside.result.generatedAt, NOW);

  let clockCalls = 0;
  const viaClock = search(created.path, {
    query: 'invoice',
    now: undefined,
    clock: () => {
      clockCalls += 1;
      return NOW;
    },
  });
  assert.equal(clockCalls, 1);
  assert.equal(viaClock.result.generatedAt, NOW);
  assert.equal(viaClock.index.builtAt, NOW);

  const later = '2027-03-01T00:00:00.000Z';
  const laterBundle = search(created.path, { query: 'invoice', now: later });
  assert.equal(laterBundle.result.generatedAt, later);
  assert.equal(laterBundle.index.builtAt, later);
  assert.equal(laterBundle.provenance.generatedAt, later);
});

test('provenance is content-free, names missing categories and matches index counts', (t) => {
  const created = fixture(t);
  const bundle = search(created.path);
  const provenance = bundle.provenance;
  assert.deepEqual(
    [...provenance.missingCategories].sort(),
    ['chats', 'plugins', 'templates'],
  );
  for (const category of ['chats', 'templates', 'plugins']) {
    assert.equal(provenance.categories[category].available, false);
    assert.equal(provenance.categories[category].source, null);
    assert.equal(typeof provenance.categories[category].reason, 'string');
    assert.ok(provenance.categories[category].reason.length > 0);
    assert.equal(provenance.categories[category].count, 0);
  }
  for (const category of UNIVERSAL_SEARCH_CATEGORIES) {
    const descriptor = provenance.categories[category];
    assert.equal(descriptor.count, bundle.index.counts[category]);
    assert.equal(typeof descriptor.available, 'boolean');
  }
  assert.equal(provenance.categories.files.metadataOnly, true);
  assert.equal(provenance.categories.prompts.source, 'prompt_runs');
  assert.equal(provenance.categories.tasks.source, 'goals');
  assert.equal(provenance.indexed, bundle.index.recordCount);
  assert.equal(provenance.readOnly, true);
  assert.equal(provenance.contentFree, true);
  assert.ok(provenance.limitations.length >= 10);
  assert.equal(provenance.ownershipPolicy.unknownOwnership.startsWith('excluded'), true);
  assert.equal(provenance.ownershipPolicy.explicitShares, 'not consulted in this slice');

  const provenanceJson = JSON.stringify(provenance);
  for (const sentinel of [
    'Atlas Invoice Manager', 'invoice-export-2026.csv', 'Workspace invoice approval rule',
    'pr-owner', 'goal-active', 'ownerprivateinvoice', 'W379', 'zombie',
  ]) {
    assert.equal(provenanceJson.includes(sentinel), false, `provenance leaked content: ${sentinel}`);
  }

  const denied = search(created.path, { userId: 'user-outsider' });
  assert.equal(denied.provenance.indexed, 0);
  for (const category of UNIVERSAL_SEARCH_CATEGORIES) {
    assert.equal(denied.provenance.categories[category].count, 0);
  }
});

test('results are deterministic for the same injected now and an empty query never dumps records', (t) => {
  const created = fixture(t);
  const first = search(created.path);
  const second = search(created.path);
  assert.equal(first.result.digest, second.result.digest);
  assert.equal(first.index.digest, second.index.digest);
  assert.equal(first.result.total, second.result.total);
  assert.equal(first.result.returned, second.result.returned);
  assert.deepEqual(first.result.results.map((row) => row.id), second.result.results.map((row) => row.id));

  const blank = search(created.path, { query: '   ' });
  assert.equal(blank.allowed, true);
  assert.equal(blank.result.total, 0);
  assert.equal(blank.result.returned, 0);
  assert.equal(blank.result.empty, true);
  assert.equal(JSON.stringify(blank.result).includes('Atlas Invoice Manager'), false);
  // The index still exists (only result output is empty for an empty query).
  assert.ok(blank.index.recordCount > 0);
});

test('invalid store, missing identity and invalid option shapes fail with stable adapter codes', (t) => {
  const created = fixture(t);
  assert.throws(
    () => resolveUniversalSearchAccess(null, { userId: OWNER, workspaceId: WS }),
    (error) => error.code === 'universalSearchAdapter/invalid-store',
  );
  assert.throws(
    () => searchUniversalSearchFromSqlite(join(created.dir, 'missing.db'), {
      userId: OWNER, workspaceId: WS, now: NOW,
    }),
    (error) => error.code === 'universalSearchAdapter/sqlite-open-failed',
  );
  assert.throws(
    () => search(created.path, { userId: '' }),
    (error) => error.code === 'universalSearchAdapter/invalid-user',
  );
  assert.throws(
    () => search(created.path, { workspaceId: '' }),
    (error) => error.code === 'universalSearchAdapter/invalid-workspace',
  );
  assert.throws(
    () => search(created.path, { accountId: '' }),
    (error) => error.code === 'universalSearchAdapter/invalid-account',
  );
  assert.throws(
    () => searchUniversalSearchFromSqlite(created.path, []),
    (error) => error.code === 'universalSearchAdapter/invalid-options',
  );
  assert.throws(
    () => buildUniversalSearchIndexFromSqlite(created.path, {
      userId: OWNER, workspaceId: WS, now: NOW, query: 'invoice',
    }),
    (error) => error.code === 'universalSearchAdapter/invalid-options',
  );
  const ro = new DatabaseSync(created.path, { readOnly: true });
  try {
    assert.throws(
      () => resolveUniversalSearchAccess(ro, { userId: OWNER, workspaceId: WS, now: NOW }),
      (error) => error.code === 'universalSearchAdapter/invalid-options',
    );
  } finally {
    ro.close();
  }
});

test('adapter source is SELECT-only, readOnly, clock-injected and free of network or process access', () => {
  const sourcePath = fileURLToPath(new URL('../src/universalSearchAdapter.js', import.meta.url));
  const source = readFileSync(sourcePath, 'utf8');
  assert.equal(/Date\.now/.test(source), false, 'no wall clock');
  assert.equal(/new Date\s*\(\s*\)/.test(source), false, 'no implicit wall clock');
  assert.equal(/Math\.random/.test(source), false, 'no randomness');
  assert.equal(/\bfetch\s*\(/.test(source), false, 'no network fetch');
  assert.equal(/node:(fs|net|http|https|dgram|tls|child_process)/.test(source), false, 'no fs/net imports');
  assert.equal(/setTimeout|setInterval/.test(source), false, 'no timers');
  assert.equal(/\bprocess\./.test(source), false, 'no process access');
  assert.equal(/\.\s*(run|exec)\s*\(/.test(source), false, 'no statement execution');
  assert.equal(/\bPRAGMA\b/.test(source), false, 'no pragmas');
  assert.equal(
    /\b(INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+\w+\s+SET|DROP\s+TABLE|ALTER\s+TABLE|CREATE\s+TABLE|REPLACE\s+INTO)\b/.test(source),
    false,
    'no mutating SQL',
  );
  assert.equal(/readOnly:\s*true/.test(source), true, 'DatabaseSync readOnly option present');
  assert.equal(
    /new DatabaseSync\(dbPath, \{ readOnly: true \}\)/.test(source),
    true,
    'SQLite file is opened read-only',
  );
});
