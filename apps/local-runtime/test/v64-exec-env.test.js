// V6.4 A09 (remaining) — per-execution OS environment isolation.
//
// A shared / non-owner execution (account B, same tenant, own organization,
// no membership in A's organization, explicit execute share) must NOT inherit
// the instance owner's process environment or arbitrary host secrets. Child
// processes get a per-execution HOME/TMPDIR under the runtime data temp root,
// an allow-listed environment and a sanitized PATH. The verified instance
// owner (and the auth-unconfigured legacy runtime) keeps the legacy inherited
// environment via an explicit `legacy` mode.
//
// Real auth-gated createApp + temp SQLite (migrations through 0065) + loopback
// test IdP sessions for owner A and second-tenant-org owner B. No live Google
// login, no provider CLI, no model/network call, no production data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { createApp } from '../src/app.js';
import { localAIAdmissionTestOptions } from './localAIAdmissionFixture.js'; // W876: synthetic trusted evidence/telemetry for the allowed local-model path
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import {
  buildExecutionEnvironment, ensureExecutionEnvironment, defaultRunner, runAllowedCommand,
} from '../../../packages/shall-execute/src/index.js';

const CLIENT_ID = '1234567890-w176test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w176-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43116/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-17601', email: 'w176-owner@example.invalid', email_verified: true,
  name: 'W176 Owner', picture: 'https://example.invalid/w176-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-17602', email: 'w176-second@example.invalid', email_verified: true,
  name: 'W176 Second', picture: 'https://example.invalid/w176-second.png',
});

// Distinctive non-real sentinel values. They are only ever asserted absent
// from isolated child environments and from persisted logs/checkpoints.
const HOST_SECRET_ENV = Object.freeze({
  W176_OWNER_SENTINEL: 'w176-owner-sentinel-value-9c1f',
  OPENAI_API_KEY: 'sk-w176-owner-not-real-0001',
  AWS_SECRET_ACCESS_KEY: 'w176-aws-secret-sentinel-0002',
  GITHUB_TOKEN: 'ghp_w176sentinel0003',
  SSH_AUTH_SOCK: '/tmp/w176-owner-ssh-agent.sock',
  ANTHROPIC_API_KEY: 'sk-ant-w176-sentinel-0004',
  GOOGLE_APPLICATION_CREDENTIALS: '/tmp/w176-owner-home/.gcp/adc.json',
  SHALL_W176_OWNER_SECRET: 'w176-shall-owner-sentinel-0005',
  BASH_ENV: '/tmp/w176-owner-home/.bashrc',
  ZDOTDIR: '/tmp/w176-owner-home/.zsh',
  NODE_OPTIONS: '--trace-warnings',
  NPM_TOKEN: 'npm_w176sentinel0006',
});

const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  SHALL_TEST_ONLY_IDP: undefined,
});

async function withEnv(overrides, run) {
  const saved = {};
  for (const key of Object.keys(overrides)) saved[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function startIdp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function tempDatabase() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v64-exec-env-'));
  return {
    dir,
    dbPath: join(dir, 'exec-env.sqlite'),
    cleanup() { rmSync(dir, { recursive: true, force: true }); },
  };
}

function assertShareSchema(runtime) {
  const migrations = runtime.db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((row) => row.version);
  assert.equal(migrations.at(-1), '0071_v8_marketplace_favorites_collections', '0067 must be the applied head migration');
  assert.ok(migrations.includes('0062_v64_accounts_identity'), 'account/session migrations must be applied');
}

async function withAuthRuntime(provider, run, extraOptions = {}) {
  return withEnv({
    SHALL_GOOGLE_CLIENT_ID: provider.clientId, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
  }, async () => {
    const temp = tempDatabase();
    const runtime = createApp({
      dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false, authTestIdp: provider,
      pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
      ...localAIAdmissionTestOptions(['w176-local-coder']), // W876: synthetic trusted evidence/telemetry for the allowed local path
      ...extraOptions,
    });
    try {
      assertShareSchema(runtime);
      await run(runtime, temp.dir);
    } finally {
      try { runtime.db.close(); } finally { temp.cleanup(); }
    }
  });
}

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), raw: line };
  }
  return null;
}

function requestWithCookie(app, method, path, { body, cookie } = {}) {
  const init = { method, headers: {} };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return app.request(`http://localhost${path}`, init);
}

async function getWithCookie(app, path, cookie) {
  return requestWithCookie(app, 'GET', path, { cookie });
}

async function signIn(app, { params = {} } = {}) {
  const startRes = await requestWithCookie(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(startRes.status, 200, `start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `test IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}`, token: session.value };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w176-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key ?? `w176-link-${subject}` });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w176-test-verified-identity' },
  });
}

// B is a second org_owner in the SAME tenant with its OWN organization: no
// membership in A's organization, so all access must come from an explicit share.
function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w176_second';
  const userId = 'u_w176_second_owner';
  const workspaceId = 'w_w176_second';
  const projectId = 'p_w176_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(orgId, owner.tenant_id, 'W176 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, SECOND_USER.email, 'W176 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(workspaceId, orgId, 'W176 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W176 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

async function prepareAccounts(runtime) {
  await linkIdentity(runtime, { subject: OWNER_USER.sub });
  const second = createSecondAccount(runtime);
  await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
  const owner = await signIn(runtime.app);
  const other = await signIn(runtime.app, { params: { test_user: '1' } });
  const ownerMe = await (await getWithCookie(runtime.app, '/api/v1/auth/me', owner.cookie)).json();
  const otherMe = await (await getWithCookie(runtime.app, '/api/v1/auth/me', other.cookie)).json();
  assert.notEqual(ownerMe.principal.accountId, otherMe.principal.accountId);
  assert.equal(otherMe.principal.tenantId, ownerMe.principal.tenantId);
  return {
    second, owner, other,
    ownerAccountId: ownerMe.principal.accountId, ownerUserId: ownerMe.principal.userId,
    secondAccountId: otherMe.principal.accountId, secondUserId: otherMe.principal.userId,
  };
}

function makeTempGitRepo(baseDir, label) {
  const dir = join(baseDir, label);
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@shall.local'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Shall Test'], { cwd: dir });
  writeFileSync(join(dir, 'README.md'), '# w176 env fixture\n');
  execFileSync('git', ['add', 'README.md'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'initial'], { cwd: dir });
  return realpathSync(dir);
}

function seedSharedProject(runtime, baseDir) {
  const db = runtime.db;
  const w1 = runtime.bootstrap.workspaceId;
  const p1 = 'p_w176_shared';
  db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(p1, w1, 'W176 Shared Project', 'greenfield', 'active');
  db.prepare(`INSERT INTO work_items (id, project_id, kind, title, description, acceptance_json, priority, stage, classification)
    VALUES (?,?,?,?,?,?,?,?,?)`).run('wi_w176_one', p1, 'task', 'W176 env fixture', 'W176 shared environment fixture', '[]', 'medium', 'backlog', 'internal');
  const repoDir = makeTempGitRepo(baseDir, 'w176-repo');
  db.prepare(`INSERT INTO repositories (id, project_id, provider, name, url, default_branch, local_path)
    VALUES (?,?,?,?,?,?,?)`).run('repo_w176_one', p1, 'local', 'w176 fixture', 'local://w176', 'main', repoDir);
  db.prepare("UPDATE providers SET auth_status='authenticated', eligibility_json='{\"unattendedEligible\":true}' WHERE kind='codex'").run();
  return { w1, p1, wi1: 'wi_w176_one', repoDir };
}

function seedLocalModel(db) {
  db.prepare("INSERT INTO models (id, source, identifier, publisher, lifecycle) VALUES ('m_w176','ollama','w176-local-coder','Shall','active')").run();
  db.prepare("INSERT INTO model_scores (model_id, level, weights_profile, total, evidence_coverage, confidence) VALUES ('m_w176','verified','balanced_engineering',92,1,1)").run();
}

function makeExecutionProbe() {
  const calls = [];
  return {
    calls,
    runner: async ({ provider, prompt, cwd, context, environment }) => {
      calls.push({ provider, prompt, cwd, context, environment });
      return { output: 'w176 synthetic provider output', exitCode: 0, durationMs: 5 };
    },
  };
}

async function createShare(runtime, cookie, body) {
  const res = await requestWithCookie(runtime.app, 'POST', '/api/v1/shares', { cookie, body });
  assert.equal(res.status, 201, await res.clone().text());
  return (await res.json()).share;
}

async function tickUntilPromptSettled(runtime, id, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    runtime.scheduler.started = true;
    runtime.scheduler.tick();
    const row = runtime.db.prepare('SELECT status, error, work_item_id, steps_json FROM prompt_runs WHERE id = ?').get(id);
    if (row && !['queued', 'running'].includes(row.status)) return row;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`prompt ${id} did not settle within ${timeoutMs}ms: ${JSON.stringify(runtime.db.prepare('SELECT id,status,error,lease_owner FROM prompt_runs ORDER BY rowid').all())}`);
}

function assertNoSentinelValues(haystack, label) {
  for (const value of Object.values(HOST_SECRET_ENV)) {
    assert.ok(!String(haystack).includes(value), `${label} must not contain a host sentinel value`);
  }
}

// ---------------------------------------------------------------------------
// 1. Pure policy: allow-listed scrubbed env + per-execution temp HOME/TMPDIR.
// ---------------------------------------------------------------------------
test('V6.4 A09 env: buildExecutionEnvironment is a pure isolated allow-list policy with per-execution temp HOME/TMPDIR; legacy is an explicit copy', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'w176-env-policy-')));
  const fakeHome = '/usr/local/w176-owner-home';
  const baseEnv = {
    PATH: `${fakeHome}/.local/bin:${fakeHome}/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin`,
    HOME: fakeHome, TMPDIR: `${fakeHome}/tmp`, LANG: 'en_US.UTF-8', TZ: 'Asia/Dubai', TERM: 'xterm-256color',
    ...HOST_SECRET_ENV,
    AWS_ACCESS_KEY_ID: 'AKIAW176SENTINEL',
    CODEX_HOME: `${fakeHome}/.codex`,
    CLAUDE_CONFIG_DIR: `${fakeHome}/.claude`,
    npm_config_cache: `${fakeHome}/.npm`,
    NPM_CONFIG_REGISTRY: 'https://owner-registry.invalid/',
    PYTHONPATH: `${fakeHome}/.pylibs`,
  };
  const ctx = {
    executionId: 'ex_w176_unit_1', contextHash: 'a'.repeat(64), projectId: 'p_w176', tenantId: 't_w176',
    environment: { EVIL: 'from-context' }, env: { EVIL2: 'from-context' }, HOME: '/tmp/w176-attacker',
  };
  const env = buildExecutionEnvironment(ctx, { baseEnv, tempRoot: root, platform: 'linux' });

  assert.equal(env.mode, 'isolated');
  assert.ok(env.home.startsWith(`${root}${sep}`), 'HOME must live under the execution temp root');
  assert.ok(env.tmp.startsWith(`${root}${sep}`), 'TMPDIR must live under the execution temp root');
  assert.notEqual(env.home, env.tmp);
  assert.equal(env.env.HOME, env.home);
  assert.equal(env.env.TMPDIR, env.tmp);
  assert.equal(env.env.TMP, env.tmp);
  assert.equal(env.env.TEMP, env.tmp);
  assert.ok(env.env.XDG_CONFIG_HOME.startsWith(`${env.home}${sep}`));
  assert.ok(env.env.XDG_CACHE_HOME.startsWith(`${env.home}${sep}`));
  assert.equal(env.env.HOME === fakeHome, false, 'owner HOME must not be inherited');
  assert.equal(env.env.TMPDIR === `${fakeHome}/tmp`, false);

  // No secret, credential, shell-hook, owner-tool or runtime-config variable.
  for (const key of [
    ...Object.keys(HOST_SECRET_ENV), 'AWS_ACCESS_KEY_ID', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR',
    'npm_config_cache', 'NPM_CONFIG_REGISTRY', 'PYTHONPATH', 'EVIL', 'EVIL2', 'SHELL', 'USER', 'LOGNAME',
  ]) assert.equal(Object.hasOwn(env.env, key), false, `${key} must not be inherited by an isolated execution`);

  // PATH is sanitized: trusted system dirs remain, owner-home dirs are gone.
  assert.ok(env.env.PATH.split(':').includes('/usr/local/bin'));
  assert.ok(env.env.PATH.split(':').includes('/usr/bin'));
  assert.ok(!env.env.PATH.includes(fakeHome), 'PATH must not include any owner-home directory');
  assert.ok(!env.env.PATH.split(':').some((entry) => entry.includes('owner-registry')));
  assert.equal(env.env.CI, '1');
  assert.equal(env.env.GIT_TERMINAL_PROMPT, '0');
  assert.equal(env.env.GIT_CONFIG_NOSYSTEM, '1');
  assert.ok(env.env.GIT_CONFIG_GLOBAL.startsWith(`${env.home}${sep}`));
  assert.equal(env.env.LANG, 'en_US.UTF-8');

  // Same execution context => deterministic path; another execution => another path.
  const again = buildExecutionEnvironment(ctx, { baseEnv, tempRoot: root, platform: 'linux' });
  assert.equal(again.home, env.home);
  assert.equal(again.digest, env.digest);
  const other = buildExecutionEnvironment({ ...ctx, executionId: 'ex_w176_unit_2' }, { baseEnv, tempRoot: root, platform: 'linux' });
  assert.notEqual(other.home, env.home);
  assert.notEqual(other.digest, env.digest);
  // Hostile context fields cannot choose a path: traversal-shaped ids are hashed.
  const hostile = buildExecutionEnvironment({ ...ctx, executionId: '../../escape', projectId: '../../../etc' },
    { baseEnv, tempRoot: root, platform: 'linux' });
  assert.ok(hostile.home.startsWith(`${root}${sep}`));
  assert.ok(!hostile.home.includes('..'));

  // Pure: the base env object is not mutated and no directories were created.
  assert.equal(baseEnv.HOME, fakeHome);
  assert.equal(existsSync(env.home), false, 'buildExecutionEnvironment must not create directories');

  // Explicit legacy owner mode preserves the inherited environment by value.
  const legacy = buildExecutionEnvironment(ctx, { baseEnv, mode: 'legacy', tempRoot: root, platform: 'linux' });
  assert.equal(legacy.mode, 'legacy');
  assert.equal(legacy.env.HOME, fakeHome);
  assert.equal(legacy.env.W176_OWNER_SENTINEL, HOST_SECRET_ENV.W176_OWNER_SENTINEL);
  assert.equal(legacy.env.OPENAI_API_KEY, HOST_SECRET_ENV.OPENAI_API_KEY);
  assert.equal(legacy.env.PATH, baseEnv.PATH);
  assert.deepEqual(legacy.env, baseEnv);
  assert.notEqual(legacy.env, baseEnv, 'legacy must return a copy, not the caller object');

  assert.throws(() => buildExecutionEnvironment(ctx, { baseEnv, mode: 'bogus' }), /unknown execution environment mode/);
  assert.throws(() => buildExecutionEnvironment({}, { baseEnv }), /requires context\.executionId/);

  // ensureExecutionEnvironment creates both dirs with owner-only permissions.
  ensureExecutionEnvironment(env);
  assert.equal(statSync(env.home).isDirectory(), true);
  assert.equal(statSync(env.tmp).isDirectory(), true);
  assert.equal(statSync(env.home).mode & 0o777, 0o700);
  assert.equal(statSync(env.tmp).mode & 0o777, 0o700);
  rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// 2. The real spawn sites receive the policy env (never the host secrets).
// ---------------------------------------------------------------------------
test('V6.4 A09 env: defaultRunner and runAllowedCommand spawn with the scrubbed env for isolated mode, legacy owner env stays inherited', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'w176-env-spawn-')));
  try {
    const fakeHome = join(root, 'owner-home');
    mkdirSync(fakeHome, { recursive: true });
    const cwd = join(root, 'repo');
    mkdirSync(cwd, { recursive: true });
    const baseEnv = {
      PATH: `/usr/local/bin:/usr/bin:/bin:${fakeHome}/bin`,
      HOME: fakeHome, TMPDIR: join(fakeHome, 'tmp'), LANG: 'C',
      ...HOST_SECRET_ENV,
    };
    const context = { executionId: 'ex_w176_spawn_1', contextHash: 'b'.repeat(64), projectId: 'p_w176' };
    const isolated = buildExecutionEnvironment(context, { baseEnv, tempRoot: root });

    // Provider CLI probe: records ONLY env variable names and HOME/PATH/TMPDIR.
    const outNames = join(root, 'names.txt');
    const probe = join(root, 'probe-provider.sh');
    writeFileSync(probe, [
      '#!/bin/sh',
      'out="$2"',
      '{',
      '  printf "HOME=%s\\n" "$HOME"',
      '  printf "TMPDIR=%s\\n" "$TMPDIR"',
      '  printf "PATH=%s\\n" "$PATH"',
      '  /usr/bin/env | /usr/bin/cut -d= -f1 | /usr/bin/sort',
      '} > "$out"',
      '',
    ].join('\n'));
    chmodSync(probe, 0o755);

    const isolatedResult = await defaultRunner({
      provider: probe, prompt: outNames, cwd, timeoutMs: 5000, context, environment: isolated,
    });
    assert.equal(isolatedResult.exitCode, 0, isolatedResult.output);
    const content = readFileSync(outNames, 'utf8');
    assert.ok(content.includes(`HOME=${isolated.home}`), 'provider child must get the per-execution HOME');
    assert.ok(!content.includes(fakeHome), 'child env must not expose the owner HOME');
    assert.ok(!content.includes('W176_OWNER_SENTINEL'));
    assert.ok(!content.includes('OPENAI_API_KEY'));
    assert.ok(!content.includes('SSH_AUTH_SOCK'));
    assert.ok(!content.includes('AWS_SECRET_ACCESS_KEY'));
    assert.ok(!content.includes('NODE_OPTIONS'));
    assert.ok(!content.includes('BASH_ENV'));
    assertNoSentinelValues(content, 'provider child env dump');

    // Legacy mode is explicit: the owner env is inherited, same as before.
    const outLegacy = join(root, 'names-legacy.txt');
    const legacy = buildExecutionEnvironment(context, { baseEnv, mode: 'legacy' });
    const legacyResult = await defaultRunner({
      provider: probe, prompt: outLegacy, cwd, timeoutMs: 5000, context, environment: legacy,
    });
    assert.equal(legacyResult.exitCode, 0, legacyResult.output);
    const legacyContent = readFileSync(outLegacy, 'utf8');
    assert.ok(legacyContent.includes(`HOME=${fakeHome}`));
    assert.ok(legacyContent.includes('W176_OWNER_SENTINEL'), 'owner legacy env keeps the inherited host sentinel');
    assert.ok(legacyContent.includes('OPENAI_API_KEY'));

    // runAllowedCommand (coding-agent tool/verification runner) gets `env` too.
    const namesFile = join(root, 'allowed-names.json');
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name: 'w176-env-fixture', type: 'module', scripts: { test: 'node --test' } }));
    writeFileSync(join(cwd, 'env.test.mjs'), [
      "import { test } from 'node:test';",
      "import { writeFileSync } from 'node:fs';",
      `test('record env names', () => { writeFileSync(${JSON.stringify(namesFile)}, JSON.stringify({ home: process.env.HOME, keys: Object.keys(process.env).sort() })); });`,
      '',
    ].join('\n'));
    const allowed = await runAllowedCommand(['node', '--test'], { cwd, timeoutMs: 30_000, env: isolated.env });
    assert.equal(allowed.exitCode, 0, allowed.output);
    const recorded = JSON.parse(readFileSync(namesFile, 'utf8'));
    assert.equal(recorded.home, isolated.home);
    assert.ok(!recorded.keys.includes('W176_OWNER_SENTINEL'));
    assert.ok(!recorded.keys.includes('OPENAI_API_KEY'));
    assert.ok(!recorded.keys.includes('SSH_AUTH_SOCK'));
    assert.ok(!recorded.keys.includes('NODE_OPTIONS'));
    assert.ok(recorded.keys.includes('CI'));

    // A direct LocalCodingAgent-style integration is covered by the app prompt
    // test below; here assert the policy export stays attached to dispatch.
    assert.equal(isolated.mode, 'isolated');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 3. Real auth-gated execute route: owner baseline keeps host env; shared B
//    gets the isolated environment object, scrubbed env, temp HOME/TMPDIR and
//    still only the project's repository as cwd. Secrets are never persisted.
// ---------------------------------------------------------------------------
test('V6.4 A09 env: shared B direct execution cannot see owner sentinel/host secrets while owner legacy env is preserved', async () => {
  const provider = await startIdp();
  const probe = makeExecutionProbe();
  try {
    await withAuthRuntime(provider, async (runtime, baseDir) => {
      const accounts = await prepareAccounts(runtime);
      const data = seedSharedProject(runtime, baseDir);

      await withEnv(HOST_SECRET_ENV, async () => {
        // Owner baseline: explicit legacy mode → inherited env preserved.
        const ownerRun = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
          cookie: accounts.owner.cookie, body: { projectId: data.p1 },
        });
        assert.equal(ownerRun.status, 200, await ownerRun.clone().text());
        assert.equal((await ownerRun.json()).status, 'completed');
        assert.equal(probe.calls.length, 1);
        const ownerEnv = probe.calls[0].environment;
        assert.equal(ownerEnv.mode, 'legacy');
        assert.equal(ownerEnv.env.W176_OWNER_SENTINEL, HOST_SECRET_ENV.W176_OWNER_SENTINEL);
        assert.equal(ownerEnv.env.OPENAI_API_KEY, HOST_SECRET_ENV.OPENAI_API_KEY);
        assert.equal(ownerEnv.env.HOME, process.env.HOME);
        assert.equal(probe.calls[0].cwd, data.repoDir);

        // Explicit execute share for B → shared direct dispatch.
        const share = await createShare(runtime, accounts.owner.cookie, {
          accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1,
          actions: ['read', 'write', 'execute'],
        });
        assert.deepEqual(share.actions, ['read', 'write', 'execute']);

        const sharedRun = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
          cookie: accounts.other.cookie, body: { projectId: data.p1 },
        });
        const sharedText = await sharedRun.clone().text();
        assert.equal(sharedRun.status, 200, sharedText);
        const sharedBody = JSON.parse(sharedText);
        assert.equal(sharedBody.status, 'completed');
        assert.equal(sharedBody.directory, data.repoDir);

        assert.equal(probe.calls.length, 2);
        const sharedCall = probe.calls[1];
        assert.equal(sharedCall.context.initiatingUserId, accounts.secondUserId);
        assert.equal(sharedCall.cwd, data.repoDir, 'cwd must be the project repository, never process.cwd()');
        assert.equal(sharedCall.environment.mode, 'isolated');

        const child = sharedCall.environment.env;
        for (const key of Object.keys(HOST_SECRET_ENV)) {
          assert.equal(Object.hasOwn(child, key), false, `${key} must not reach a shared execution`);
        }
        assert.equal(Object.hasOwn(child, 'SHALL_API_TOKEN'), false);
        assert.equal(child.HOME, sharedCall.environment.home);
        assert.notEqual(child.HOME, process.env.HOME);
        assert.ok(child.HOME.startsWith(join(baseDir, 'execution-env') + sep),
          'per-execution HOME must live under the runtime data temp root');
        assert.ok(child.TMPDIR.startsWith(join(baseDir, 'execution-env') + sep));
        assert.equal(statSync(child.HOME).isDirectory(), true);
        assert.equal(statSync(child.TMPDIR).isDirectory(), true);
        assert.equal(statSync(child.HOME).mode & 0o777, 0o700);
        if (process.env.HOME) {
          assert.ok(!child.PATH.split(':').includes(process.env.HOME), 'PATH must not contain the owner HOME');
          assert.ok(!child.PATH.startsWith(process.env.HOME), 'PATH must not include owner-home directories');
        }
        assert.ok(child.PATH.split(':').includes('/usr/bin'));

        // The environment values must not be recorded in audits/checkpoints.
        assertNoSentinelValues(JSON.stringify(sharedCall.environment), 'runner environment');
        const auditRows = runtime.db.prepare('SELECT payload_json FROM audit_events').all().map((row) => row.payload_json).join('\n');
        const checkpointRows = runtime.db.prepare('SELECT summary_json FROM checkpoints').all().map((row) => row.summary_json).join('\n');
        assertNoSentinelValues(auditRows, 'audit_events');
        assertNoSentinelValues(checkpointRows, 'checkpoints');
        assert.ok(!auditRows.includes(sharedCall.environment.home), 'per-execution paths stay out of audit payloads');
        assert.ok(!checkpointRows.includes(sharedCall.environment.home), 'per-execution paths stay out of checkpoint summaries');
        // git evidence was collected with the scrubbed env (branch still resolved).
        assert.equal(sharedBody.git.branch, 'main');
        assert.equal(sharedBody.git.gitRev.length > 0, true);
      });
    }, { executionRunner: probe.runner, scheduler: { pollMs: 60_000 } });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 4. Scheduled prompt path: B's execute-mode prompt reaches the local coding
//    agent with the isolated environment and the authorized project directory.
// ---------------------------------------------------------------------------
test('V6.4 A09 env: shared B scheduled prompt passes the isolated environment to the local coding agent with project cwd only', async () => {
  const provider = await startIdp();
  const agentCalls = [];
  const fakeAgent = {
    async run(input) {
      agentCalls.push(input);
      return {
        status: 'verified', summary: 'w176 fixture verified', changedFiles: ['README.md'],
        verification: { passed: true, command: ['node', '--test'], exitCode: 0 },
        iterations: 1, toolCalls: 0, changed: true, gitRev: 'w176fixture', branch: 'main',
        directory: input.directory, diffHash: '0'.repeat(64), diffExcerpt: '', events: [],
      };
    },
  };
  try {
    await withAuthRuntime(provider, async (runtime, baseDir) => {
      const accounts = await prepareAccounts(runtime);
      const data = seedSharedProject(runtime, baseDir);
      seedLocalModel(runtime.db);
      await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1,
        actions: ['read', 'write', 'execute'],
      });

      await withEnv(HOST_SECRET_ENV, async () => {
        const created = await requestWithCookie(runtime.app, 'POST', '/api/v1/prompts', {
          cookie: accounts.other.cookie,
          body: { projectId: data.p1, promptText: 'w176 shared env scheduled prompt', mode: 'execute' },
        });
        assert.equal(created.status, 201, await created.clone().text());
        const prompt = await created.json();

        const settled = await tickUntilPromptSettled(runtime, prompt.id);
        assert.equal(settled.status, 'completed', `${settled.status}: ${settled.error ?? ''}`);
        assert.equal(agentCalls.length, 1, 'the local coding agent must be invoked once');
        const call = agentCalls[0];
        assert.equal(call.directory, data.repoDir, 'agent cwd is the authorized project repository');
        assert.equal(call.environment.mode, 'isolated');
        const child = call.environment.env;
        for (const key of Object.keys(HOST_SECRET_ENV)) {
          assert.equal(Object.hasOwn(child, key), false, `${key} must not reach a shared coding-agent run`);
        }
        assert.ok(child.HOME.startsWith(join(baseDir, 'execution-env') + sep));
        assert.notEqual(child.HOME, process.env.HOME);
        assert.equal(child.CI, '1');
        assert.ok(child.XDG_CONFIG_HOME.startsWith(`${child.HOME}${sep}`));
        assert.equal(statSync(child.HOME).isDirectory(), true);
        assert.equal(statSync(child.TMPDIR).isDirectory(), true);
        assert.equal(statSync(child.HOME).mode & 0o777, 0o700);

        // No sentinel value is persisted into prompt steps, checkpoints or audits.
        const promptRows = runtime.db.prepare('SELECT prompt_text, steps_json, error, output_text FROM prompt_runs').all()
          .map((row) => JSON.stringify(row)).join('\n');
        const checkpointRows = runtime.db.prepare('SELECT summary_json FROM checkpoints').all().map((row) => row.summary_json).join('\n');
        const auditRows = runtime.db.prepare('SELECT payload_json FROM audit_events').all().map((row) => row.payload_json).join('\n');
        assertNoSentinelValues(promptRows, 'prompt_runs');
        assertNoSentinelValues(checkpointRows, 'checkpoints');
        assertNoSentinelValues(auditRows, 'audit_events');
      });
    }, {
      codingAgent: fakeAgent,
      codingModelCall: async () => { throw new Error('w176: local model must not be called in this fixture'); },
      scheduler: { pollMs: 60_000 },
    });
  } finally { await provider.close(); }
});
