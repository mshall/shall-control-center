import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync, statSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { createPlaywrightAdapter } from '../../../packages/shall-plugins/src/local-adapters.js';
import { invokeAdapter } from '../../../packages/shall-plugins/src/adapter-contract.js';
import { CATALOG_ENTRIES } from '../../../packages/shall-plugins/src/catalog.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
const PINNED = '1.66.1';

function tmp(t, prefix = 'shall-v65-pw-live-') {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * Default (repo) resolution: no playwrightModulePath / playwrightExecutablePath in ctx.
 * Returns true when the browser-backed probe can run. Skips ONLY when playwright-core
 * resolved from the installed dependency but its Chromium cache is genuinely absent.
 * Any manifest/module resolution failure is a test failure, never a skip.
 */
async function defaultBrowserReady(t, adapter) {
  const health = await adapter.healthCheck({});
  if (health.ok) {
    assert.equal(health.data.moduleSource, 'runtime');
    assert.equal(health.data.executableSource, 'playwright-default');
    assert.equal(health.data.chromiumInstalled, true);
    return true;
  }
  const browserCacheMissing = health.error?.code === 'missing_tool'
    && health.error?.details?.moduleSource === 'runtime'
    && /browser binary/i.test(health.error?.message ?? '');
  assert.ok(browserCacheMissing, `default playwright resolution failed before the browser-cache prerequisite: ${JSON.stringify(health)}`);
  t.skip('Chromium browser cache is genuinely unavailable on this machine; run `npx playwright-core install chromium` (playwright-core 1.66.1 resolves from the repo dependency).');
  return false;
}

test('playwright live: root + @shall/shall-plugins declare playwright-core 1.66.1 and the lock installs it', () => {
  const rootPkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const pluginsPkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'packages/shall-plugins/package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'));

  // Exact pin: playwright-core 1.66.1 expects Chromium revision 1260. A caret range could
  // silently move to a revision whose browser is not cached.
  assert.equal(rootPkg.dependencies['playwright-core'], PINNED);
  assert.equal(pluginsPkg.dependencies['playwright-core'], PINNED);
  assert.equal(lock.packages[''].dependencies['playwright-core'], PINNED);
  assert.equal(lock.packages['packages/shall-plugins'].dependencies['playwright-core'], PINNED);
  assert.equal(lock.packages['node_modules/playwright-core'].version, PINNED);
  assert.match(lock.packages['node_modules/playwright-core'].resolved, /^https:\/\/registry\.npmjs\.org\/playwright-core\//);
  assert.match(lock.packages['node_modules/playwright-core'].integrity, /^sha512-/);

  // The adapter resolves playwright-core through createRequire(import.meta.url) from
  // packages/shall-plugins/src, so the installed workspace copy must be the pinned one.
  const installed = createRequire(import.meta.url).resolve('playwright-core');
  const installedPkg = JSON.parse(readFileSync(path.join(path.dirname(installed), 'package.json'), 'utf8'));
  assert.equal(installedPkg.version, PINNED);
  assert.ok(installed.includes(`${path.sep}node_modules${path.sep}playwright-core${path.sep}`), installed);
});

test('playwright live: default npm-installed runtime runs the real HTTP probe (no module/executable overrides)', async (t) => {
  const adapter = createPlaywrightAdapter();
  if (!(await defaultBrowserReady(t, adapter))) return;

  const dir = tmp(t);
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>Shall Playwright Live Probe</title><body><h1>probe ok</h1><script>console.error("probe console error")</script></body>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;

  // Deliberately NO playwrightModulePath and NO playwrightExecutablePath: only approvals.
  const ctx = { approvedOrigins: [origin], approvedRoots: [dir], screenshotDir: dir };
  const res = await invokeAdapter(adapter, 'run', { url: `${origin}/`, timeoutMs: 20000, screenshot: true }, ctx);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.data.status, 200);
  assert.equal(res.data.title, 'Shall Playwright Live Probe');
  assert.match(res.data.textExcerpt, /probe ok/);
  assert.ok(res.data.consoleErrors.includes('probe console error'), JSON.stringify(res.data.consoleErrors));
  assert.deepEqual(res.data.pageErrors, []);
  assert.ok(res.data.screenshotPath && existsSync(res.data.screenshotPath));
  assert.equal(realpathSync(path.dirname(res.data.screenshotPath)), realpathSync(dir));
  assert.ok(statSync(res.data.screenshotPath).size > 1000, 'screenshot should be a real PNG, not an empty file');
  assert.equal(readFileSync(res.data.screenshotPath).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(res.meta.moduleSource, 'runtime');
  assert.equal(res.meta.headless, true);
  assert.equal(res.meta.blockedRequests, 0);

  // Approval is still enforced: an origin that was not approved is refused before launch.
  const denied = await invokeAdapter(adapter, 'run', { url: 'https://example.org/' }, ctx);
  assert.equal(denied.ok, false);
  assert.equal(denied.error.code, 'policy_denied');
});

test('playwright live: default runtime opens a temp file:// page inside approvedRoots', async (t) => {
  const adapter = createPlaywrightAdapter();
  if (!(await defaultBrowserReady(t, adapter))) return;

  const dir = tmp(t);
  const outsideDir = tmp(t, 'shall-v65-pw-outside-');
  const pageFile = path.join(dir, 'probe.html');
  writeFileSync(pageFile, '<!doctype html><title>Shall Playwright File Probe</title><body><h1>file probe ok</h1><script>console.error("file probe console error")</script></body>');
  const outsideFile = path.join(outsideDir, 'outside.html');
  writeFileSync(outsideFile, '<!doctype html><title>Outside</title><body>outside</body>');

  const res = await invokeAdapter(adapter, 'run', { url: pathToFileURL(pageFile).href, timeoutMs: 20000, screenshot: true }, { approvedRoots: [dir], screenshotDir: dir });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.data.title, 'Shall Playwright File Probe');
  assert.match(res.data.textExcerpt, /file probe ok/);
  assert.ok(res.data.consoleErrors.includes('file probe console error'), JSON.stringify(res.data.consoleErrors));
  assert.ok(res.data.screenshotPath && existsSync(res.data.screenshotPath));
  assert.equal(res.meta.moduleSource, 'runtime');
  assert.equal(res.meta.headless, true);

  const denied = await invokeAdapter(adapter, 'run', { url: pathToFileURL(outsideFile).href }, { approvedRoots: [dir] });
  assert.equal(denied.ok, false);
  assert.equal(denied.error.code, 'policy_denied');
});

test('playwright live: catalog snapshot records the default-runtime live verification (5 local tools live)', () => {
  const entry = CATALOG_ENTRIES.find((e) => e.id === 'playwright');
  assert.ok(entry, 'playwright catalog entry exists');
  assert.equal(entry.verification.state, 'live-verified');
  assert.equal(entry.verification.liveVerified, true);
  assert.match(entry.verification.evidence, /playwright-core 1\.66\.1/);
  assert.match(entry.verification.evidence, /1260/);
  assert.match(entry.verification.evidence, /HTTP 200/);
  const live = CATALOG_ENTRIES.filter((e) => e.verification.state === 'live-verified').map((e) => e.id).sort();
  assert.deepEqual(live, ['docker', 'git', 'ollama', 'playwright', 'sqlite']);
});
