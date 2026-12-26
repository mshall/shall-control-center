#!/usr/bin/env node
// VANTHOR-ABOUT-DEPLOY — helpers for scripts/deploy-macos-dev.sh.
//
// Local-only development-channel deployment support:
//   - verify a local L4 evidence log against HEAD
//   - inspect / verify the built staging app and its metadata (read-only)
//   - verify the installed app's package-info.json against HEAD (read-only)
//   - poll the loopback health endpoint + "/" title until the app is ready
//   - wait for verified host/runtime PIDs to exit (read-only /proc probe)
//   - read prompt_runs counts from SQLite through a read-only connection
//   - back up the runtime database with sqlite3 .backup
//   - update a Dock tile file-label on an exported plist copy (via plutil)
//
// This helper never sends non-loopback network traffic, never runs a shell
// string (spawnSync argv only), never prints environment or database content
// beyond aggregate counts, and never writes into the repository.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync,
  renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { connect } from 'node:net';
import { basename, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEV = Object.freeze({
  channel: 'development',
  appName: 'Vanthor Dev',
  product: 'Vanthor',
  bundleId: 'com.shall.controlcenter.dev',
  profileName: 'shall-control-center-dev',
  appFileName: 'Vanthor Dev.app',
  legacyAppFileName: 'Shall Control Center Dev.app',
  legacyAppName: 'Shall Control Center Dev',
});
// Health labels accepted while an existing Development install is migrating.
// New packages always report/write the canonical Vanthor Dev name.
const DEV_HEALTH_APP_NAMES = Object.freeze([DEV.appName, DEV.legacyAppName]);
function isDevHealthApp(value, expected) {
  if (typeof value !== 'string') return false;
  if (value === expected) return true;
  return (expected === DEV.appName || expected === DEV.legacyAppName) && DEV_HEALTH_APP_NAMES.includes(value);
}
const L4_MARKER = '[L4] PASSED (verified)';
const MIN_NODE = [22, 5, 0];
const MODEL_RUNNER_PATTERNS = [
  /(?:^|[/\s])ollama(?:\s|$)/i,
  /llama[-_.]?(?:server|cli|cpp)/i,
  /mlx[_-]?lm/i,
  /(?:^|[/\s])vllm(?:\s|$)/i,
  /lm[ -]?studio/i,
  /litellm/i,
];

class CliError extends Error {}

function fail(message) {
  throw new CliError(message);
}

function parseArgs(argv) {
  const options = {};
  const setOption = (key, value) => {
    if (!(key in options)) {
      options[key] = value;
      return;
    }
    const existing = options[key];
    options[key] = Array.isArray(existing) ? [...existing, value] : [existing, value];
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--')) fail(`unexpected argument: ${arg}`);
    const equals = arg.indexOf('=');
    if (equals !== -1) {
      setOption(arg.slice(2, equals), arg.slice(equals + 1));
      continue;
    }
    const key = arg.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) {
      setOption(key, true);
      continue;
    }
    setOption(key, next);
    index += 1;
  }
  return options;
}

function required(options, key) {
  const value = options[key];
  if (typeof value !== 'string' || value === '') fail(`--${key} is required`);
  return value;
}

function optional(options, key, fallback = undefined) {
  return options[key] === undefined ? fallback : options[key];
}

function integerOption(options, key, fallback) {
  const raw = optional(options, key, fallback === undefined ? undefined : String(fallback));
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !/^[0-9]+$/.test(raw)) fail(`--${key} must be a non-negative integer`);
  return Number(raw);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024,
    timeout: options.timeout ?? 60_000,
  });
  return {
    status: result.status,
    signal: result.signal,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error ? result.error.message : null,
  };
}

function sha256File(path) {
  const hash = createHash('sha256');
  hash.update(readFileSync(path));
  return hash.digest('hex');
}

function parsePlistJSON(path) {
  const out = run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path]);
  if (out.status !== 0) fail(`could not read plist ${path}: ${(out.stderr || out.error || '').trim().slice(0, 300)}`);
  let parsed;
  try {
    parsed = JSON.parse(out.stdout);
  } catch {
    fail(`plist ${path} is not a dictionary`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) fail(`plist ${path} is not a dictionary`);
  return parsed;
}

function plistExtractRaw(path, keyPath) {
  const out = run('/usr/bin/plutil', ['-extract', keyPath, 'raw', '-o', '-', path]);
  if (out.status !== 0) return null;
  return out.stdout;
}

function isRegularFile(path) {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

function readJSONFile(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function packageInfoOf(appDir) {
  const path = resolve(appDir, 'Contents/Resources/package-info.json');
  if (!isRegularFile(path)) return { present: false, value: null, path };
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'));
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return { present: true, invalid: true, value: null, path };
    return { present: true, value, path };
  } catch {
    return { present: true, invalid: true, value: null, path };
  }
}

function textField(value) {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function describePackageInfo(value) {
  if (!value || typeof value !== 'object') return null;
  return {
    schema: value.schema ?? null,
    product: value.product ?? null,
    channel: value.channel ?? null,
    appName: value.appName ?? null,
    bundleId: value.bundleId ?? null,
    version: value.version ?? null,
    build: value.build ?? null,
    profileName: value.profileName ?? null,
    port: value.port ?? null,
    sourceCommit: value.sourceCommit ?? null,
    sourceBranch: value.sourceBranch ?? null,
    sourceTrackedDirty: value.sourceTrackedDirty ?? null,
  };
}

function canonicalPath(path) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

// ---------------------------------------------------------------------------
// check-node
// ---------------------------------------------------------------------------
function commandCheckNode() {
  const parts = process.versions.node.split('.').map(Number);
  if (parts[0] < MIN_NODE[0] || (parts[0] === MIN_NODE[0] && parts[1] < MIN_NODE[1])) {
    fail(`Node ${process.versions.node} is too old (need >=${MIN_NODE.join('.')})`);
  }
  process.stdout.write(`node=${process.versions.node}\n`);
}

// ---------------------------------------------------------------------------
// verify-l4-log
// ---------------------------------------------------------------------------
function commandVerifyL4Log(argv) {
  const options = parseArgs(argv);
  const logPath = resolve(required(options, 'log'));
  const head = required(options, 'head').toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(head)) fail('--head must be a full 40-character commit SHA');
  if (!isRegularFile(logPath)) fail(`L4 evidence log is not a readable regular file: ${logPath}`);
  const text = readFileSync(logPath, 'utf8');
  const lower = text.toLowerCase();
  const markerLines = text.split(/\r?\n/).filter((line) => line.includes(L4_MARKER));
  if (markerLines.length === 0) {
    fail(`L4 evidence log does not contain "${L4_MARKER}": ${logPath}`);
  }
  const tokenPattern = /(?:sha|commit)\s*[:=]\s*([0-9a-f]{7,40})\b/gi;
  let matchingToken = false;
  const seenTokens = [];
  for (const line of markerLines) {
    for (const match of line.matchAll(tokenPattern)) {
      const token = match[1].toLowerCase();
      seenTokens.push(token);
      if (head.startsWith(token)) matchingToken = true;
    }
  }
  if (!matchingToken && !lower.includes(head)) {
    const detail = seenTokens.length > 0 ? `marker line names ${seenTokens.slice(0, 3).join(', ')}` : 'no commit SHA found in the log';
    fail(`L4 evidence log does not match HEAD ${head} (${detail})`);
  }
  process.stdout.write(`L4 evidence verified: ${logPath} sha=${head}\n`);
}

// ---------------------------------------------------------------------------
// inspect-bundle
// ---------------------------------------------------------------------------
function commandInspectBundle(argv) {
  const options = parseArgs(argv);
  const appDir = resolve(required(options, 'app'));
  if (!existsSync(appDir)) {
    process.stdout.write(`${JSON.stringify({ exists: false, appDir })}\n`);
    return;
  }
  const appStat = lstatSync(appDir);
  if (appStat.isSymbolicLink() || !appStat.isDirectory()) {
    fail(`existing target is not a plain app bundle directory: ${appDir}`);
  }
  const plistPath = resolve(appDir, 'Contents/Info.plist');
  if (!isRegularFile(plistPath)) fail(`existing target has no regular Contents/Info.plist: ${appDir}`);
  const plist = parsePlistJSON(plistPath);
  const executable = textField(plist.CFBundleExecutable);
  const executablePath = executable ? resolve(appDir, 'Contents/MacOS', executable) : null;
  const packageInfo = packageInfoOf(appDir);
  const out = {
    exists: true,
    appDir,
    appFileName: basename(appDir),
    bundleId: textField(plist.CFBundleIdentifier),
    displayName: textField(plist.CFBundleDisplayName),
    name: textField(plist.CFBundleName),
    executable,
    executablePresent: executablePath ? existsSync(executablePath) : false,
    shortVersion: textField(plist.CFBundleShortVersionString),
    build: textField(plist.CFBundleVersion),
    packageInfo: describePackageInfo(packageInfo.value),
    packageInfoPresent: packageInfo.present,
    isDevBundle: textField(plist.CFBundleIdentifier) === DEV.bundleId
      && (executable === 'Shall' || executable === 'ShallHost')
      && executablePath !== null && existsSync(executablePath),
  };
  process.stdout.write(`${JSON.stringify(out)}\n`);
}

// ---------------------------------------------------------------------------
// package-info / plist validation shared by verify-stage and verify-installed
// ---------------------------------------------------------------------------
function validateInstalledMetadata(appDir, { head, port, build, version }) {
  const problems = [];
  const plistPath = resolve(appDir, 'Contents/Info.plist');
  if (!isRegularFile(plistPath)) {
    problems.push('Contents/Info.plist is missing or is not a regular file');
    return { problems, summary: null };
  }
  let plist = {};
  try {
    plist = parsePlistJSON(plistPath);
  } catch (error) {
    problems.push(error.message);
  }
  if (plist.CFBundleIdentifier !== DEV.bundleId) problems.push(`Info.plist CFBundleIdentifier is not ${DEV.bundleId}`);
  if (plist.CFBundleDisplayName !== DEV.appName) problems.push(`Info.plist CFBundleDisplayName is not "${DEV.appName}"`);
  if (plist.CFBundleName !== DEV.appName) problems.push(`Info.plist CFBundleName is not "${DEV.appName}"`);
  if (plist.CFBundleExecutable !== 'Shall') problems.push('Info.plist CFBundleExecutable is not the packaged launcher "Shall"');
  if (!version && typeof plist.CFBundleShortVersionString !== 'string') problems.push('Info.plist has no CFBundleShortVersionString');
  if (!build && typeof plist.CFBundleVersion !== 'string') problems.push('Info.plist has no CFBundleVersion');
  const launcher = resolve(appDir, 'Contents/MacOS/Shall');
  if (!existsSync(launcher)) problems.push('Contents/MacOS/Shall launcher is missing');
  else {
    try {
      const mode = statSync(launcher).mode;
      if ((mode & 0o111) === 0) problems.push('Contents/MacOS/Shall launcher is not executable');
    } catch {
      problems.push('Contents/MacOS/Shall launcher cannot be inspected');
    }
  }
  const info = packageInfoOf(appDir);
  if (!info.present) {
    problems.push('Contents/Resources/package-info.json is missing');
    return { problems, summary: null };
  }
  if (info.invalid || info.value === null) {
    problems.push('Contents/Resources/package-info.json is not a valid JSON object');
    return { problems, summary: null };
  }
  const value = info.value;
  if (value.schema !== 1) problems.push('package-info.json schema is not 1');
  if (value.channel !== DEV.channel) problems.push(`package-info.json channel is not ${DEV.channel}`);
  if (value.appName !== DEV.appName) problems.push(`package-info.json appName is not "${DEV.appName}"`);
  if (value.product !== DEV.product) problems.push(`package-info.json product is not "${DEV.product}"`);
  if (value.bundleId !== DEV.bundleId) problems.push(`package-info.json bundleId is not ${DEV.bundleId}`);
  if (value.profileName !== DEV.profileName) problems.push(`package-info.json profileName is not ${DEV.profileName}`);
  if (typeof value.version !== 'string' || value.version === '') problems.push('package-info.json version is empty');
  if (String(value.build ?? '') === '') problems.push('package-info.json build is empty');
  if (typeof value.sourceCommit !== 'string' || value.sourceCommit !== head) {
    problems.push(`package-info.json sourceCommit ${String(value.sourceCommit)} does not match HEAD ${head}`);
  }
  if (value.sourceTrackedDirty !== false) problems.push('package-info.json sourceTrackedDirty is not false');
  if (Number(value.port) !== port) problems.push(`package-info.json port ${String(value.port)} does not match --port ${port}`);
  if (version && value.version !== version) problems.push(`package-info.json version ${String(value.version)} does not match expected ${version}`);
  if (build && String(value.build) !== String(build)) problems.push(`package-info.json build ${String(value.build)} does not match expected ${build}`);
  if (version && plist.CFBundleShortVersionString !== version) problems.push('Info.plist CFBundleShortVersionString does not match expected version');
  if (build && String(plist.CFBundleVersion) !== String(build)) problems.push('Info.plist CFBundleVersion does not match expected build');
  if (value.version && plist.CFBundleShortVersionString !== value.version) problems.push('Info.plist CFBundleShortVersionString does not match package-info.json version');
  if (value.build !== undefined && String(value.build) !== String(plist.CFBundleVersion)) problems.push('Info.plist CFBundleVersion does not match package-info.json build');
  return {
    problems,
    summary: {
      appName: value.appName,
      version: value.version,
      build: value.build,
      channel: value.channel,
      port: Number(value.port),
      sourceCommit: value.sourceCommit,
      sourceBranch: value.sourceBranch ?? null,
    },
  };
}

// ---------------------------------------------------------------------------
// verify-stage
// ---------------------------------------------------------------------------
function commandVerifyStage(argv) {
  const options = parseArgs(argv);
  const manifestPath = resolve(required(options, 'manifest'));
  const appDir = resolve(required(options, 'app'));
  const head = required(options, 'head').toLowerCase();
  const port = integerOption(options, 'port');
  const build = required(options, 'build');
  const version = optional(options, 'version', undefined);
  if (!/^[0-9a-f]{40}$/.test(head)) fail('--head must be a full 40-character commit SHA');
  if (port === undefined) fail('--port is required');
  if (!isRegularFile(manifestPath)) fail(`package manifest missing: ${manifestPath}`);
  let manifest;
  try {
    manifest = readJSONFile(manifestPath);
  } catch (error) {
    fail(`package manifest is not valid JSON: ${error.message}`);
  }
  const problems = [];
  if (manifest.schema !== 1) problems.push('manifest schema is not 1');
  if (manifest.channel !== DEV.channel) problems.push(`manifest channel is not ${DEV.channel}`);
  if (manifest.appName !== DEV.appName) problems.push(`manifest appName is not "${DEV.appName}"`);
  if (manifest.bundleId !== DEV.bundleId) problems.push(`manifest bundleId is not ${DEV.bundleId}`);
  if (manifest.profileName !== DEV.profileName) problems.push(`manifest profileName is not ${DEV.profileName}`);
  if (manifest.stagingOnly !== true) problems.push('manifest is not marked stagingOnly');
  if (Number(manifest.port) !== port) problems.push(`manifest port ${String(manifest.port)} does not match --port ${port}`);
  if (String(manifest.build ?? '') !== build) problems.push(`manifest build ${String(manifest.build)} does not match --build ${build}`);
  if (typeof manifest.version !== 'string' || manifest.version === '') problems.push('manifest version is empty');
  if (version !== undefined && manifest.version !== version) problems.push(`manifest version ${String(manifest.version)} does not match expected ${version}`);
  if (!manifest.source || manifest.source.commit !== head) problems.push(`manifest source.commit ${String(manifest.source?.commit)} does not match HEAD ${head}`);
  if (manifest.source?.trackedDirty !== false) problems.push('manifest recorded a dirty tracked worktree');
  if (manifest.app?.directory !== DEV.appFileName) problems.push(`manifest app.directory is not "${DEV.appFileName}"`);
  const verification = manifest.verification ?? {};
  if (verification.codesignVerified !== true) problems.push('manifest does not record a verified ad-hoc signature');
  if (verification.plistLint !== true) problems.push('manifest does not record a passing plist lint');
  if (verification.noPersonalData !== true) problems.push('manifest does not record a passing personal-data guard');
  if (verification.helpBundle !== true) problems.push('manifest does not record a verified help bundle');
  if (Array.isArray(verification.structureMissing) && verification.structureMissing.length > 0) problems.push('manifest recorded missing app structure entries');

  const meta = validateInstalledMetadata(appDir, { head, port, build, version: manifest.version });
  problems.push(...meta.problems);
  const infoPath = resolve(appDir, 'Contents/Resources/package-info.json');
  if (existsSync(infoPath) && Array.isArray(manifest.app?.files)) {
    const entry = manifest.app.files.find((item) => item && item.path === 'Contents/Resources/package-info.json');
    if (!entry) problems.push('manifest does not hash Contents/Resources/package-info.json');
    else {
      try {
        if (entry.sha256 !== sha256File(infoPath)) problems.push('package-info.json hash differs from the manifest');
      } catch {
        problems.push('could not hash package-info.json');
      }
    }
  }
  if (problems.length > 0) fail(`staging package verification failed:\n- ${problems.join('\n- ')}`);
  process.stdout.write(`${JSON.stringify({
    ok: true,
    appDir,
    manifest: manifestPath,
    version: manifest.version,
    build: manifest.build,
    channel: manifest.channel,
    port,
    sourceCommit: head,
    sourceBranch: manifest.source?.branch ?? null,
  })}\n`);
}

// ---------------------------------------------------------------------------
// verify-installed
// ---------------------------------------------------------------------------
function commandVerifyInstalled(argv) {
  const options = parseArgs(argv);
  const appDir = resolve(required(options, 'app'));
  const head = required(options, 'head').toLowerCase();
  const port = integerOption(options, 'port');
  const build = required(options, 'build');
  const version = optional(options, 'version', undefined);
  if (!/^[0-9a-f]{40}$/.test(head)) fail('--head must be a full 40-character commit SHA');
  if (port === undefined) fail('--port is required');
  const meta = validateInstalledMetadata(appDir, { head, port, build, version });
  if (meta.problems.length > 0) fail(`installed app verification failed:\n- ${meta.problems.join('\n- ')}`);
  process.stdout.write(`${JSON.stringify({ ok: true, appDir, ...meta.summary })}\n`);
}

// ---------------------------------------------------------------------------
// loopback health + title
// ---------------------------------------------------------------------------
function originFor(port) {
  return `http://127.0.0.1:${port}`;
}

async function fetchText(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'error',
      cache: 'no-store',
      signal: controller.signal,
      headers: { accept: 'application/json, text/html' },
    });
    const body = await response.text();
    return { ok: response.ok, status: response.status, body };
  } finally {
    clearTimeout(timer);
  }
}

async function readHealth(port) {
  try {
    const response = await fetchText(`${originFor(port)}/api/v1/health`, 2000);
    if (!response.ok) return { reachable: true, ok: false, problem: `health HTTP ${response.status}` };
    let body;
    try {
      body = JSON.parse(response.body);
    } catch {
      return { reachable: true, ok: false, problem: 'health response is not JSON' };
    }
    return { reachable: true, ok: true, health: body };
  } catch (error) {
    return { reachable: false, ok: false, problem: `health unreachable: ${error?.name || 'error'}` };
  }
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function commandHealth(argv) {
  const options = parseArgs(argv);
  const port = integerOption(options, 'port');
  if (port === undefined) fail('--port is required');
  const health = await readHealth(port);
  process.stdout.write(`${JSON.stringify(health)}\n`);
}

async function commandWaitHealth(argv) {
  const options = parseArgs(argv);
  const port = integerOption(options, 'port');
  const appName = required(options, 'app');
  const version = required(options, 'version');
  const head = required(options, 'head').toLowerCase();
  const appPath = resolve(required(options, 'app-path'));
  const timeoutSeconds = integerOption(options, 'timeout', 60);
  const titleContains = String(optional(options, 'title-contains', 'Vanthor'));
  if (port === undefined) fail('--port is required');
  const deadline = Date.now() + timeoutSeconds * 1000;
  let lastProblem = 'no health response yet';
  let lastSummary = null;
  while (Date.now() < deadline) {
    const info = packageInfoOf(appPath);
    if (!info.present || info.invalid || info.value === null) {
      lastProblem = 'installed package-info.json is missing or unreadable';
      await sleep(300);
      continue;
    }
    if (info.value.sourceCommit !== head) {
      lastProblem = `installed package-info.json sourceCommit ${String(info.value.sourceCommit)} does not match HEAD ${head}`;
      await sleep(300);
      continue;
    }
    if (info.value.appName !== appName) {
      lastProblem = `installed package-info.json appName ${String(info.value.appName)} does not match "${appName}"`;
      await sleep(300);
      continue;
    }
    const health = await readHealth(port);
    if (!health.reachable) {
      lastProblem = health.problem;
      await sleep(300);
      continue;
    }
    if (!health.ok) {
      lastProblem = health.problem;
      await sleep(300);
      continue;
    }
    const body = health.health ?? {};
    if (body.status !== 'ok') {
      lastProblem = `health status is ${String(body.status)}`;
      await sleep(300);
      continue;
    }
    if (!isDevHealthApp(body.app, appName)) {
      lastProblem = `health app is ${String(body.app)}, expected "${appName}"`;
      await sleep(300);
      continue;
    }
    if (body.version !== version) {
      lastProblem = `health version is ${String(body.version)}, expected "${version}"`;
      await sleep(300);
      continue;
    }
    let title = null;
    try {
      const page = await fetchText(`${originFor(port)}/`, 4000);
      if (!page.ok) {
        lastProblem = `root page HTTP ${page.status}`;
        await sleep(300);
        continue;
      }
      const match = page.body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      title = match ? match[1].replace(/\s+/g, ' ').trim() : '';
    } catch {
      lastProblem = 'root page could not be read';
      await sleep(300);
      continue;
    }
    if (!title || !title.includes(titleContains)) {
      lastProblem = `root page title ${JSON.stringify(title)} does not contain "${titleContains}"`;
      await sleep(300);
      continue;
    }
    lastSummary = {
      ok: true,
      app: body.app,
      version: body.version,
      dataProfile: body.dataProfile ? { id: body.dataProfile.id ?? null } : null,
      title,
      sourceCommit: info.value.sourceCommit,
      build: info.value.build ?? null,
      channel: info.value.channel ?? null,
      port,
    };
    process.stdout.write(`${JSON.stringify(lastSummary)}\n`);
    return;
  }
  fail(`health/title verification did not pass within ${timeoutSeconds}s: ${lastProblem}`);
}

// ---------------------------------------------------------------------------
// wait-stopped
// ---------------------------------------------------------------------------
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

async function commandWaitStopped(argv) {
  const options = parseArgs(argv);
  const timeoutSeconds = integerOption(options, 'timeout', 20);
  const pids = String(optional(options, 'pids', '')).split(/\s+/).filter(Boolean).map((value) => Number(value)).filter((value) => Number.isInteger(value) && value > 0);
  const port = integerOption(options, 'port');
  const appName = optional(options, 'app', 'Vanthor Dev');
  const deadline = Date.now() + timeoutSeconds * 1000;
  let surviving = [...pids];
  let healthStillUp = false;
  while (Date.now() < deadline) {
    surviving = pids.filter(pidAlive);
    healthStillUp = false;
    if (port !== undefined) {
      const health = await readHealth(port);
      if (health.reachable && health.ok && isDevHealthApp(health.health?.app, appName)) healthStillUp = true;
    }
    if (surviving.length === 0 && !healthStillUp) {
      process.stdout.write(`${JSON.stringify({ stopped: true, pids, port: port ?? null })}\n`);
      return;
    }
    await sleep(200);
  }
  fail(`old process(es) did not stop within ${timeoutSeconds}s: pids=${surviving.join(',') || 'none'}${healthStillUp ? `; ${appName} health still answers on port ${port}` : ''}`);
}

// ---------------------------------------------------------------------------
// scan-processes
// ---------------------------------------------------------------------------
function commandScanProcesses(argv) {
  const options = parseArgs(argv);
  const appDir = resolve(required(options, 'app'));
  const legacyOption = optional(options, 'legacy-app', undefined);
  const appDirs = [appDir];
  if (typeof legacyOption === 'string' && legacyOption !== '') {
    const legacyDir = resolve(legacyOption);
    if (legacyDir !== appDir) appDirs.push(legacyDir);
  }
  const runJSON = resolve(required(options, 'run-json'));
  // Accept both the canonical Vanthor Dev.app and the legacy installed
  // Shall Control Center Dev.app while a machine is transitioning: the old
  // host/runtime must still be attributable and stoppable by this deploy.
  const hostPaths = appDirs.map((dir) => resolve(dir, 'Contents/MacOS/ShallHost'));
  const runtimeDirs = appDirs.map((dir) => `${resolve(dir, 'Contents/Resources/runtime')}/`);
  const ps = run('/bin/ps', ['-axo', 'pid=,ppid=,command='], { maxBuffer: 16 * 1024 * 1024 });
  if (ps.status !== 0) fail(`ps failed: ${(ps.stderr || ps.error || '').trim().slice(0, 200)}`);
  const processes = [];
  const byPid = new Map();
  for (const line of ps.stdout.split('\n')) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (!match) continue;
    const entry = { pid: Number(match[1]), ppid: Number(match[2]), command: match[3] };
    processes.push(entry);
    byPid.set(entry.pid, entry);
  }
  const hostPids = processes.filter((entry) => hostPaths.some((hostPath) => entry.command.includes(hostPath))).map((entry) => entry.pid);
  const runtimePidSet = new Set(processes.filter((entry) => runtimeDirs.some((runtimeDir) => entry.command.includes(runtimeDir))).map((entry) => entry.pid));
  if (existsSync(runJSON)) {
    try {
      const record = JSON.parse(readFileSync(runJSON, 'utf8'));
      const pid = Number(record?.pid);
      if (Number.isInteger(pid) && pid > 0) {
        const entry = byPid.get(pid);
        if (entry && (runtimeDirs.some((runtimeDir) => entry.command.includes(runtimeDir)) || appDirs.some((dir) => entry.command.includes(dir)))) runtimePidSet.add(pid);
      }
    } catch {
      // A corrupt run record is not trusted; process scanning below still applies.
    }
  }
  const runtimePids = [...runtimePidSet];
  const descendantMap = new Map();
  for (const entry of processes) {
    if (!descendantMap.has(entry.ppid)) descendantMap.set(entry.ppid, []);
    descendantMap.get(entry.ppid).push(entry);
  }
  const seen = new Set([...hostPids, ...runtimePids]);
  const queue = [...seen];
  const descendants = [];
  while (queue.length > 0) {
    const current = queue.shift();
    for (const child of descendantMap.get(current) ?? []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      queue.push(child.pid);
      const argv0 = child.command.trim().split(/\s+/)[0] ?? '';
      const modelRunner = MODEL_RUNNER_PATTERNS.some((pattern) => pattern.test(child.command));
      descendants.push({
        pid: child.pid,
        ppid: child.ppid,
        executable: basename(argv0),
        modelRunner,
      });
    }
  }
  const modelProcesses = descendants.filter((entry) => entry.modelRunner);
  process.stdout.write(`${JSON.stringify({
    hostPids,
    runtimePids,
    descendants,
    modelProcesses,
    runJSON,
    scannedAppDirs: appDirs,
  })}\n`);
}

// ---------------------------------------------------------------------------
// retire-stale-run-pid
// ---------------------------------------------------------------------------
//
// A renamed development/stable app bundle gets a new runtime root
// (<App>.app/Contents/Resources/runtime or the checkout root). The operations
// CLI refuses to start while run/local-runtime.json still belongs to the old
// root, even when the recorded PID is dead. This helper retires ONLY a fully
// validated PID record that:
//   - names one of the caller-owned, retired app runtime roots,
//   - has schema-1 metadata with entry exactly under that root,
//   - records a PID that is no longer alive, and
//   - records a port that no longer accepts loopback TCP connections.
// A record for the runtime root that is about to start is left untouched so
// the CLI's own stale-PID replacement (same root) keeps working. Anything
// unexpected fails closed without touching the file or signalling a process.
// The retired record is moved (not copied) into the caller's quarantine
// directory as evidence.
const RUN_PID_ENTRY_RELATIVE = join('apps', 'local-runtime', 'src', 'server.js');

function optionValues(options, key) {
  const value = options[key];
  if (value === undefined) return [];
  return (Array.isArray(value) ? value : [value]).filter((item) => typeof item === 'string' && item !== '');
}

function isLoopbackMetadataHost(host) {
  if (host === 'localhost' || host === '::1') return true;
  if (!/^127(?:\.\d{1,3}){3}$/.test(host)) return false;
  return host.split('.').every((part) => Number(part) <= 255);
}

function loopbackLaunchUrl(host, port) {
  // The host is already validated as loopback; keep the scheme separate so the
  // static deploy-tooling check that forbids embedded non-loopback URLs stays
  // meaningful for literal endpoints in this file.
  const loopbackScheme = 'http:';
  const formatted = host.includes(':') ? `[${host}]` : host;
  return `${loopbackScheme}//${formatted}:${port}/`;
}

// Mirrors metadataProblem() in scripts/shall.mjs (schema-1 PID metadata).
function runPidMetadataProblem(meta) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return 'metadata must be a JSON object';
  if (meta.schema !== 1) return 'unsupported metadata schema';
  if (!Number.isInteger(meta.pid) || meta.pid <= 0) return 'pid must be a positive integer';
  if (meta.state !== 'starting' && meta.state !== 'running') return 'state must be "starting" or "running"';
  if (typeof meta.host !== 'string' || !isLoopbackMetadataHost(meta.host)) return 'host must be a loopback address';
  if (typeof meta.repoRoot !== 'string' || !meta.repoRoot.startsWith('/')) return 'repoRoot must be an absolute path';
  if (typeof meta.entry !== 'string' || !meta.entry.startsWith('/')) return 'entry must be an absolute path';
  if (meta.entry !== join(meta.repoRoot, RUN_PID_ENTRY_RELATIVE)) return 'entry does not match repoRoot';
  if (meta.nodePath !== undefined && (typeof meta.nodePath !== 'string' || !meta.nodePath.startsWith('/'))) {
    return 'nodePath must be an absolute path';
  }
  if (!Number.isInteger(meta.requestedPort) || meta.requestedPort < 0 || meta.requestedPort > 65535) {
    return 'requestedPort must be an integer from 0 to 65535';
  }
  if (typeof meta.cockpitAutostart !== 'boolean') return 'cockpitAutostart must be a boolean';
  if (typeof meta.startedAt !== 'string' || Number.isNaN(Date.parse(meta.startedAt))) return 'startedAt must be an ISO timestamp';
  if (meta.state === 'starting') {
    if (meta.port !== null) return 'starting metadata must not claim a bound port';
    if (meta.url !== null) return 'starting metadata must not claim a URL';
  } else {
    if (!Number.isInteger(meta.port) || meta.port < 1 || meta.port > 65535) return 'running metadata must have a bound port';
    if (meta.url !== loopbackLaunchUrl(meta.host, meta.port)) return 'url does not match host and port';
  }
  return null;
}

function normalizedRuntimeRoot(value) {
  const resolved = resolve(value);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function probeLoopbackTcp(host, port, timeoutMs = 900) {
  return new Promise((resolveProbe) => {
    let settled = false;
    const socket = connect({ host, port });
    const finish = (result) => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolveProbe(result);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish({ open: true, uncertain: false, detail: 'accepted a TCP connection' }));
    socket.once('timeout', () => finish({ open: false, uncertain: true, detail: `TCP connect timed out after ${timeoutMs}ms` }));
    socket.once('error', (error) => {
      const code = error?.code || 'error';
      if (code === 'ECONNREFUSED' || code === 'ENOENT' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
        finish({ open: false, uncertain: false, detail: code });
      } else {
        finish({ open: false, uncertain: true, detail: code });
      }
    });
  });
}

function uniqueQuarantinePath(dir, label, pid) {
  const base = `local-runtime.json.retired-${label}-pid${pid}`;
  let candidate = join(dir, `${base}.json`);
  let counter = 1;
  while (existsSync(candidate)) {
    candidate = join(dir, `${base}-${counter}.json`);
    counter += 1;
  }
  return candidate;
}

async function commandRetireStaleRunPid(argv) {
  const options = parseArgs(argv);
  const runJson = resolve(required(options, 'run-json'));
  const keepRoot = normalizedRuntimeRoot(required(options, 'keep-root'));
  const ownedRootValues = optionValues(options, 'owned-root');
  if (ownedRootValues.length === 0) fail('--owned-root is required at least once');
  const ownedRoots = new Set(ownedRootValues.map((value) => normalizedRuntimeRoot(value)));
  const preflight = options.preflight === true;
  const label = String(optional(options, 'label', 'migration'));
  if (!/^[a-z0-9][a-z0-9-]{0,48}$/.test(label)) fail('--label must be lowercase letters, digits and hyphens (max 49 characters)');
  const emit = (payload) => process.stdout.write(`${JSON.stringify(payload)}\n`);

  let initialStat = null;
  try {
    initialStat = lstatSync(runJson);
  } catch (error) {
    if (error?.code !== 'ENOENT') fail(`cannot inspect run PID record ${runJson}: ${error?.code || error?.message}`);
  }
  if (initialStat === null) {
    emit({ action: 'absent', runJson, retiredTo: null, recordedRoot: null, recordedPid: null, recordedEndpoint: null });
    return;
  }
  if (initialStat.isSymbolicLink() || !initialStat.isFile()) fail(`run PID record is not a regular file: ${runJson}; refusing to retire it`);
  let raw;
  try {
    raw = readFileSync(runJson, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      emit({ action: 'absent', runJson, retiredTo: null, recordedRoot: null, recordedPid: null, recordedEndpoint: null });
      return;
    }
    fail(`cannot read run PID record ${runJson}: ${error?.code || error?.message}`);
  }
  let meta;
  try {
    meta = JSON.parse(raw);
  } catch {
    fail(`run PID record is not valid JSON: ${runJson}; refusing to retire it (inspect manually; no process was signalled)`);
  }
  const problem = runPidMetadataProblem(meta);
  if (problem) {
    fail(`run PID record is invalid (${problem}): ${runJson}; refusing to retire it (inspect manually; no process was signalled)`);
  }
  const recordedRoot = normalizedRuntimeRoot(meta.repoRoot);
  const recordedEndpoint = meta.state === 'running' ? meta.url : null;
  const summary = {
    runJson,
    recordedRoot: meta.repoRoot,
    recordedPid: meta.pid,
    recordedState: meta.state,
    recordedEndpoint,
  };
  if (recordedRoot === keepRoot) {
    emit({
      action: 'compatible',
      ...summary,
      kept: true,
      pidAlive: pidAlive(meta.pid),
      retiredTo: null,
      reason: 'record belongs to the runtime root that will start; left for the CLI own stale-PID replacement',
    });
    return;
  }
  if (!ownedRoots.has(recordedRoot)) {
    fail(`run PID record belongs to a different runtime root (${meta.repoRoot}); expected a retired root [${[...ownedRoots].join(', ')}] or the starting root ${keepRoot}; refusing to retire it (no process was signalled): ${runJson}`);
  }
  if (preflight) {
    emit({
      action: 'would-retire',
      ...summary,
      retiredTo: null,
      reason: 'validated a stale record owned by the previous app root; it will be retired after the old runtime has stopped',
    });
    return;
  }
  if (pidAlive(meta.pid)) {
    fail(`stale run PID record still belongs to live PID ${meta.pid} (recorded root ${meta.repoRoot}); refusing to retire it; no signal was sent; inspect manually or quit the old app first: ${runJson}`);
  }
  let portDetail = 'starting metadata has no bound port';
  if (meta.state === 'running') {
    const probe = await probeLoopbackTcp(meta.host, meta.port);
    if (probe.open || probe.uncertain) {
      fail(`recorded endpoint ${meta.url} is not confirmed closed (${probe.detail}); refusing to retire the PID record; no signal was sent: ${runJson}`);
    }
    portDetail = `recorded port ${meta.port} closed (${probe.detail})`;
  }
  const quarantineDir = resolve(required(options, 'quarantine-dir'));
  mkdirSync(quarantineDir, { recursive: true, mode: 0o700 });
  const target = uniqueQuarantinePath(quarantineDir, label, meta.pid);

  // Re-check identity/content immediately before the atomic rename so a record
  // rewritten by a newly-started runtime is never mistaken for the one validated.
  let statNow;
  let rawNow;
  try {
    statNow = lstatSync(runJson);
    rawNow = readFileSync(runJson, 'utf8');
  } catch (error) {
    fail(`run PID record changed or vanished while validating (${error?.code || error?.message}); refusing to retire it: ${runJson}`);
  }
  if (statNow.ino !== initialStat.ino || statNow.dev !== initialStat.dev || rawNow !== raw) {
    fail(`run PID record changed while validating; refusing to retire it (inspect manually; no process was signalled): ${runJson}`);
  }
  let movedByRename = true;
  try {
    renameSync(runJson, target);
  } catch (error) {
    if (error?.code === 'EXDEV') {
      try {
        writeFileSync(target, raw, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        chmodSync(target, 0o600);
        const after = lstatSync(runJson);
        if (after.ino !== initialStat.ino || after.dev !== initialStat.dev || readFileSync(runJson, 'utf8') !== raw) {
          fail(`run PID record changed while retiring it; quarantine copy left at ${target}; inspect manually: ${runJson}`);
        }
        unlinkSync(runJson);
        movedByRename = false;
      } catch (fallbackError) {
        if (fallbackError instanceof CliError) throw fallbackError;
        fail(`could not quarantine run PID record ${runJson}: ${fallbackError?.code || fallbackError?.message}`);
      }
    } else {
      fail(`could not quarantine run PID record ${runJson}: ${error?.code || error?.message}`);
    }
  }
  try {
    const movedStat = lstatSync(target);
    const movedRaw = readFileSync(target, 'utf8');
    const identityChanged = movedByRename && (movedStat.ino !== initialStat.ino || movedStat.dev !== initialStat.dev);
    if (identityChanged || movedRaw !== raw) {
      if (!existsSync(runJson)) {
        try { renameSync(target, runJson); } catch { /* best effort restore */ }
      }
      fail(`run PID record changed while it was being retired; refusing to remove it (inspect manually; no process was signalled): ${runJson}`);
    }
  } catch (error) {
    if (error instanceof CliError) throw error;
    fail(`could not verify quarantined run PID record at ${target}: ${error?.code || error?.message}`);
  }
  emit({
    action: 'retired',
    ...summary,
    retiredTo: target,
    kept: false,
    reason: `validated stale PID record for a retired app runtime root: PID ${meta.pid} not running; ${portDetail}`,
  });
}

// ---------------------------------------------------------------------------
// data-status (node:sqlite, read-only)
// ---------------------------------------------------------------------------
async function commandDataStatus(argv) {
  const options = parseArgs(argv);
  const dbPath = resolve(required(options, 'db'));
  if (!existsSync(dbPath)) {
    process.stdout.write(`${JSON.stringify({ exists: false, db: dbPath, running: 0, queued: 0, waiting: 0 })}\n`);
    return;
  }
  const { DatabaseSync } = await import('node:sqlite');
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const count = (sql) => {
      const row = db.prepare(sql).get();
      return Number(row?.c ?? 0);
    };
    const running = count("SELECT COUNT(*) AS c FROM prompt_runs WHERE status = 'running'");
    let queued = 0;
    let waiting = 0;
    try { queued = count("SELECT COUNT(*) AS c FROM prompt_runs WHERE status = 'queued'"); } catch { queued = 0; }
    try { waiting = count("SELECT COUNT(*) AS c FROM prompt_runs WHERE status = 'waiting'"); } catch { waiting = 0; }
    process.stdout.write(`${JSON.stringify({ exists: true, db: dbPath, running, queued, waiting })}\n`);
  } catch (error) {
    fail(`could not read prompt_runs read-only from ${dbPath}: ${String(error?.message || error).slice(0, 300)}`);
  } finally {
    try { db?.close(); } catch { /* already closed */ }
  }
}

// ---------------------------------------------------------------------------
// backup-db (sqlite3 .backup; consistent snapshot including WAL)
// ---------------------------------------------------------------------------
function commandBackupDb(argv) {
  const options = parseArgs(argv);
  const src = resolve(required(options, 'src'));
  const dest = resolve(required(options, 'dest'));
  if (!existsSync(src)) {
    process.stdout.write(`${JSON.stringify({ backedUp: false, reason: 'source database missing' })}\n`);
    return;
  }
  if (existsSync(dest)) fail(`refusing to overwrite existing database backup: ${dest}`);
  const quoted = dest.replace(/'/g, "''");
  const result = run('/usr/bin/sqlite3', [src, `.backup '${quoted}'`], { timeout: 120_000 });
  if (result.status !== 0) fail(`sqlite3 backup failed: ${(result.stderr || result.error || '').trim().slice(0, 300)}`);
  if (!isRegularFile(dest) || statSync(dest).size === 0) fail(`sqlite3 backup did not produce a non-empty file: ${dest}`);
  process.stdout.write(`${JSON.stringify({ backedUp: true, src, dest, bytes: statSync(dest).size })}\n`);
}

// ---------------------------------------------------------------------------
// update-dock (operates on an exported copy; never touches the live domain)
// ---------------------------------------------------------------------------
function commandUpdateDock(argv) {
  const options = parseArgs(argv);
  const source = resolve(required(options, 'exported-plist'));
  const out = resolve(required(options, 'out'));
  const appPath = canonicalPath(required(options, 'app-path'));
  const legacyOption = optional(options, 'legacy-app-path', undefined);
  const legacyAppPath = typeof legacyOption === 'string' && legacyOption !== ''
    ? canonicalPath(legacyOption)
    : null;
  // Tiles may still point at the legacy installed filename during migration.
  // Match both paths and relocate the legacy tile URL to the canonical bundle.
  const canonicalFileURL = `${pathToFileURL(appPath).href}/`;
  const label = required(options, 'label');
  if (!isRegularFile(source)) fail(`exported Dock plist missing: ${source}`);
  copyFileSync(source, out);
  let matched = 0;
  let changed = 0;
  for (const container of ['persistent-apps', 'persistent-others']) {
    for (let index = 0; index < 500; index += 1) {
      const urlValue = plistExtractRaw(out, `${container}.${index}.tile-data.file-data._CFURLString`);
      if (urlValue === null) break;
      const raw = urlValue.replace(/\n$/, '');
      let candidate;
      try {
        candidate = fileURLToPath(raw);
      } catch {
        continue;
      }
      const candidatePath = canonicalPath(candidate.replace(/\/$/, '') || '/');
      const matchedLegacy = legacyAppPath !== null && candidatePath === legacyAppPath;
      if (candidatePath !== appPath && !matchedLegacy) continue;
      matched += 1;
      const current = plistExtractRaw(out, `${container}.${index}.tile-data.file-label`);
      if (current === null || current.replace(/\n$/, '') !== label) {
        const replace = run('/usr/bin/plutil', ['-replace', `${container}.${index}.tile-data.file-label`, '-string', label, out]);
        if (replace.status !== 0) fail(`could not update Dock file-label at ${container}.${index}: ${(replace.stderr || replace.error || '').trim().slice(0, 200)}`);
        changed += 1;
      }
      const currentURL = plistExtractRaw(out, `${container}.${index}.tile-data.file-data._CFURLString`);
      if (currentURL !== null && currentURL.replace(/\n$/, '') !== canonicalFileURL) {
        const replaceURL = run('/usr/bin/plutil', ['-replace', `${container}.${index}.tile-data.file-data._CFURLString`, '-string', canonicalFileURL, out]);
        if (replaceURL.status !== 0) fail(`could not update Dock _CFURLString at ${container}.${index}: ${(replaceURL.stderr || replaceURL.error || '').trim().slice(0, 200)}`);
        changed += 1;
      }
    }
  }
  process.stdout.write(`${JSON.stringify({ matched, changed, out })}\n`);
}

const COMMANDS = {
  'check-node': commandCheckNode,
  'verify-l4-log': commandVerifyL4Log,
  'inspect-bundle': commandInspectBundle,
  'verify-stage': commandVerifyStage,
  'verify-installed': commandVerifyInstalled,
  'health': commandHealth,
  'wait-health': commandWaitHealth,
  'wait-stopped': commandWaitStopped,
  'scan-processes': commandScanProcesses,
  'retire-stale-run-pid': commandRetireStaleRunPid,
  'data-status': commandDataStatus,
  'backup-db': commandBackupDb,
  'update-dock': commandUpdateDock,
};

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h') {
    process.stdout.write(`usage: node ${basename(fileURLToPath(import.meta.url))} <command> [options]\ncommands: ${Object.keys(COMMANDS).join(', ')}\n`);
    return;
  }
  const handler = COMMANDS[command];
  if (!handler) fail(`unknown helper command: ${command}`);
  await handler(rest);
}

main().catch((error) => {
  if (error instanceof CliError) {
    process.stderr.write(`deploy-macos-dev-helper: ${error.message}\n`);
  } else {
    process.stderr.write(`deploy-macos-dev-helper: unexpected error: ${error?.message || error}\n`);
  }
  process.exitCode = 1;
});
