// Read-only installed-agent discovery and owner-controlled checkbox onboarding.
//
// Discovery inspects only documented commands, configured PATH/tool locations
// and the platform Applications directory. It never scans home folders, never
// reads provider credentials, never runs an inference prompt and never enables
// a newly discovered integration. Saving an owner's checkbox selection is a
// separate, durable action.

import { execFile } from 'node:child_process';
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';

const execFileAsync = promisify(execFile);

const USER_TOOL_DIRS = [
  '.local/bin',
  '.kimi-code/bin',
  'Library/Application Support/shall-control-center/tools/bin',
  'Library/Application Support/shall-control-center/tools/ollama',
];

function withHome(home, p) { return p.startsWith('~/') ? join(home, p.slice(2)) : p; }

/**
 * The initial supported catalogue. Adding a compatible provider is data-only
 * for documented CLI/app adapters; scheduling never changes.
 */
export const KNOWN_AGENT_ADAPTERS = Object.freeze([
  {
    key: 'deepseek', name: 'DeepSeek Harness', vendor: 'DeepSeek', icon: 'DS', category: 'desktop-app',
    costCategory: 'existing-subscription', localOrRemote: 'local-app',
    capabilities: ['coding', 'chat', 'task-packages', 'handoff-import'], executionModes: ['handoff'],
    binaries: [{ name: 'dsh', versionArgs: ['--version'] }],
    appNames: ['DeepSeek Harness.app'],
    healthWhenInstalled: 'handoff_ready', authWhenInstalled: 'owner_managed',
    requiredConfig: 'No authorized unattended programmatic interface registered; use the structured handoff workflow.',
  },
  {
    key: 'claude', name: 'Claude Code', vendor: 'Anthropic', icon: 'CL', category: 'cli',
    costCategory: 'subscription', localOrRemote: 'remote-provider',
    capabilities: ['coding', 'tools', 'repository-editing'], executionModes: ['unattended', 'interactive'],
    binaries: [{ name: 'claude', versionArgs: ['--version'] }],
    authProbe: { cmd: 'claude', args: ['auth', 'status'], match: /loggedIn["\s:]+true/i },
    requiredConfig: 'Sign in through the vendor CLI; credentials stay with the CLI.',
  },
  {
    key: 'codex', name: 'OpenAI Codex CLI', vendor: 'OpenAI', icon: 'CX', category: 'cli',
    costCategory: 'subscription', localOrRemote: 'remote-provider',
    capabilities: ['coding', 'tools', 'repository-editing'], executionModes: ['unattended', 'interactive'],
    binaries: [{ name: 'codex', versionArgs: ['--version'] }],
    authProbe: { cmd: 'codex', args: ['login', 'status'], match: /logged in/i },
    requiredConfig: 'Sign in with a ChatGPT subscription through the official CLI.',
  },
  {
    key: 'cursor-agent', name: 'Cursor Agent CLI', vendor: 'Cursor', icon: 'CR', category: 'cli',
    costCategory: 'subscription', localOrRemote: 'remote-provider',
    capabilities: ['coding', 'tools', 'repository-editing'], executionModes: ['interactive', 'handoff'],
    binaries: [{ name: 'cursor-agent', versionArgs: ['--version'] }],
    authProbe: { cmd: 'cursor-agent', args: ['status'], match: /logged in|authenticated/i, negate: /not logged in/i },
    requiredConfig: 'Sign in through cursor-agent login.',
  },
  {
    key: 'kimi-cli', name: 'Kimi Code CLI', vendor: 'Moonshot AI', icon: 'KM', category: 'cli',
    costCategory: 'subscription', localOrRemote: 'remote-provider',
    capabilities: ['coding', 'tools'], executionModes: ['interactive', 'handoff'],
    binaries: [{ name: 'kimi', versionArgs: ['--version'], extraDirs: ['~/.kimi-code/bin'] }],
    requiredConfig: 'Sign in through the official CLI; unattended eligibility remains unverified until tested.',
  },
  {
    key: 'opencode', name: 'OpenCode', vendor: 'OpenCode', icon: 'OC', category: 'cli',
    costCategory: 'unknown', localOrRemote: 'unknown',
    capabilities: ['coding', 'tools'], executionModes: ['interactive', 'handoff'],
    binaries: [{ name: 'opencode', versionArgs: ['--version'] }],
    requiredConfig: 'Configure the provider and authentication inside OpenCode.',
  },
  {
    key: 'gemini-cli', name: 'Gemini CLI', vendor: 'Google', icon: 'GM', category: 'cli',
    costCategory: 'unknown', localOrRemote: 'remote-provider',
    capabilities: ['coding', 'tools'], executionModes: ['interactive', 'handoff'],
    binaries: [{ name: 'gemini', versionArgs: ['--version'] }],
    requiredConfig: 'Authenticate through the official Gemini CLI.',
  },
  {
    key: 'ollama', name: 'Ollama', vendor: 'Ollama', icon: 'OL', category: 'local-runtime',
    costCategory: 'local-inference', localOrRemote: 'local-runtime',
    capabilities: ['local-inference', 'model-management'], executionModes: ['local-api'],
    binaries: [{ name: 'ollama', versionArgs: ['--version'], extraDirs: ['~/Library/Application Support/shall-control-center/tools/ollama'] }],
    localEndpoint: 'http://127.0.0.1:11434',
    requiredConfig: 'Start the local Ollama service on loopback; no account is required.',
  },
  {
    key: 'lm-studio', name: 'LM Studio', vendor: 'LM Studio', icon: 'LM', category: 'local-runtime',
    costCategory: 'local-inference', localOrRemote: 'local-runtime',
    capabilities: ['local-inference'], executionModes: ['local-api'],
    binaries: [{ name: 'lms', versionArgs: ['version'] }],
    appNames: ['LM Studio.app'],
    localEndpoint: 'http://127.0.0.1:1234/v1/models',
    requiredConfig: 'Start the local server in LM Studio on loopback.',
  },
  {
    key: 'mlx', name: 'MLX runtime', vendor: 'Apple / MLX', icon: 'MX', category: 'local-runtime',
    costCategory: 'local-inference', localOrRemote: 'local-runtime',
    capabilities: ['local-inference'], executionModes: ['local-api'],
    moduleCheck: { cmd: 'python3', args: ['-c', 'import importlib.util as u; print("mlx_lm" if u.find_spec("mlx_lm") else "")'], match: /\bmlx_lm\b/ },
    requiredConfig: 'Install a supported MLX runtime in the active Python environment.',
  },
  {
    key: 'llama-cpp', name: 'llama.cpp', vendor: 'llama.cpp', icon: 'LC', category: 'local-runtime',
    costCategory: 'local-inference', localOrRemote: 'local-runtime',
    capabilities: ['local-inference'], executionModes: ['local-api'],
    binaries: [{ name: 'llama-server', versionArgs: ['--version'] }, { name: 'llama-cli', versionArgs: ['--version'] }],
    requiredConfig: 'Provide a compatible local model/server; paths are owner-configured.',
  },
]);

function envPath(home, env = process.env) {
  const extra = [...USER_TOOL_DIRS.map((d) => join(home, d)), `${home}/.local/share/cursor-agent/current`];
  return [...extra, ...String(env.PATH ?? '').split(delimiter).filter(Boolean)].join(delimiter);
}

function isExecutable(file) {
  try { accessSync(file, constants.X_OK); return statSync(file).isFile(); } catch { return false; }
}

/** PATH/configured-location lookup only; no directory walking. */
export function findExecutable(name, { home = homedir(), env = process.env, extraDirs = [] } = {}) {
  if (!name || name.includes('\0') || name.includes('/')) throw new Error('executable name must be a bare command name');
  const dirs = [...extraDirs.map((d) => withHome(home, d)), ...USER_TOOL_DIRS.map((d) => join(home, d)), ...String(env.PATH ?? '').split(delimiter).filter(Boolean)];
  for (const dir of dirs) {
    const candidate = resolve(dir, name);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

function appCandidates(adapter, home) {
  const out = [];
  for (const name of adapter.appNames ?? []) {
    out.push(join('/Applications', name));
    out.push(join(home, 'Applications', name));
  }
  return out.filter((p) => existsSync(p));
}

async function defaultRun(cmd, args, { timeoutMs = 4000, env } = {}) {
  try {
    const r = await execFileAsync(cmd, args, { timeout: timeoutMs, env, maxBuffer: 128 * 1024 });
    return { ok: true, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? ''), exitCode: 0 };
  } catch (error) {
    return { ok: false, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? error.message ?? ''), exitCode: Number.isInteger(error.code) ? error.code : null };
  }
}

function firstVersionLine(text) {
  const lines = String(text ?? '').split('\n').map((s) => s.trim()).filter(Boolean);
  let line = lines.find((s) => /\d+\.\d+/.test(s) && !/^(warning|error)\b/i.test(s))
    ?? lines.find((s) => /\d+\.\d+/.test(s)) ?? lines[0] ?? '';
  if (/^(warning|error)\b/i.test(line)) line = line.match(/\d+\.\d+(?:[.\w+-]*)/)?.[0] ?? line;
  return line.slice(0, 140) || null;
}

async function probeLocalEndpoint(endpoint, fetchImpl, timeoutMs = 1200) {
  if (!endpoint) return { reachable: false, models: [] };
  try {
    const signal = AbortSignal.timeout(timeoutMs);
    if (endpoint.endsWith('/v1/models')) {
      const res = await fetchImpl(endpoint, { signal });
      if (!res.ok) return { reachable: false, models: [] };
      const body = await res.json();
      return { reachable: true, models: (body.data ?? []).map((m) => m.id).filter(Boolean).slice(0, 50) };
    }
    const tags = await fetchImpl(`${endpoint}/api/tags`, { signal });
    if (!tags.ok) return { reachable: false, models: [] };
    const body = await tags.json();
    return { reachable: true, models: (body.models ?? []).map((m) => m.name).filter(Boolean).slice(0, 50) };
  } catch { return { reachable: false, models: [] }; }
}

/**
 * Discover one adapter. Pure with respect to the store; injectable runner and
 * fetch make it deterministic in tests.
 */
export async function discoverAdapter(adapter, {
  home = homedir(), env = process.env, run = defaultRun, fetchImpl = fetch, now = () => new Date(),
} = {}) {
  const runEnv = { ...env, PATH: envPath(home, env) };
  let installPath = null;
  let binary = null;
  for (const def of adapter.binaries ?? []) {
    const found = findExecutable(def.name, { home, env, extraDirs: def.extraDirs ?? [] });
    if (found) { installPath = found; binary = { ...def, path: found }; break; }
  }
  const appPath = appCandidates(adapter, home)[0] ?? null;
  if (!installPath && appPath) installPath = appPath;
  let moduleMatch = false;
  if (!installPath && adapter.moduleCheck) {
    const probe = await run(adapter.moduleCheck.cmd, adapter.moduleCheck.args, { timeoutMs: 3000, env: runEnv });
    moduleMatch = Boolean(probe.ok && adapter.moduleCheck.match.test(`${probe.stdout}\n${probe.stderr}`));
    if (moduleMatch) installPath = adapter.moduleCheck.cmd;
  }
  if (!installPath) {
    return {
      key: adapter.key, name: adapter.name, vendor: adapter.vendor, icon: adapter.icon, category: adapter.category,
      costCategory: adapter.costCategory, localOrRemote: adapter.localOrRemote, installed: false, installPath: null,
      version: null, runtimeStatus: 'not_installed', authStatus: 'not_applicable', healthStatus: 'unavailable',
      compatibility: 'not_installed', availableModels: [], capabilities: [...adapter.capabilities],
      executionModes: [...adapter.executionModes], requiredConfig: adapter.requiredConfig,
      lastVerifiedAt: now().toISOString(), selected: false, enabled: false,
    };
  }
  let version = null;
  let versionOk = false;
  if (binary) {
    const r = await run(binary.path, binary.versionArgs, { timeoutMs: 4000, env: runEnv });
    version = firstVersionLine(r.stdout || r.stderr);
    versionOk = Boolean(r.ok && version);
  } else if (appPath && process.platform === 'darwin') {
    const plist = join(appPath, 'Contents', 'Info.plist');
    if (existsSync(plist)) {
      const r = await run('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', plist], { timeoutMs: 4000, env: runEnv });
      version = firstVersionLine(r.stdout || null);
      versionOk = Boolean(r.ok && version);
    }
  }
  if (moduleMatch) { versionOk = true; version = version ?? 'python module'; }
  const local = adapter.localEndpoint ? await probeLocalEndpoint(adapter.localEndpoint, fetchImpl) : null;
  let authStatus = 'unknown';
  let healthStatus = 'installed';
  let runtimeStatus = local ? (local.reachable ? 'running' : 'installed_not_running') : 'installed';
  if (local) {
    authStatus = 'not_required';
    healthStatus = local.reachable ? 'running' : 'installed_not_running';
  } else if (adapter.authProbe) {
    const probePath = findExecutable(adapter.authProbe.cmd, { home, env }) ?? adapter.authProbe.cmd;
    const r = await run(probePath, adapter.authProbe.args, { timeoutMs: 4000, env: runEnv });
    const text = `${r.stdout}\n${r.stderr}`;
    const negated = adapter.authProbe.negate && adapter.authProbe.negate.test(text);
    if (r.ok && adapter.authProbe.match.test(text) && !negated) { authStatus = 'authenticated'; healthStatus = 'available'; }
    else { authStatus = 'action_required'; healthStatus = 'needs_auth'; }
  } else if (adapter.executionModes.includes('handoff') && (adapter.authWhenInstalled || appPath)) {
    authStatus = adapter.authWhenInstalled ?? 'owner_managed';
    healthStatus = adapter.healthWhenInstalled ?? 'handoff_ready';
  } else if (adapter.category === 'local-runtime') {
    authStatus = 'not_required';
    healthStatus = local?.reachable === false ? 'installed_not_running' : 'available';
  }
  const installedOk = versionOk || Boolean(appPath) || Boolean(moduleMatch) || (local?.reachable ?? false) || adapter.executionModes.includes('handoff');
  const compatibility = installedOk ? (adapter.executionModes.includes('handoff') && !['available', 'running'].includes(healthStatus) ? 'handoff_only' : 'compatible') : 'incompatible';
  return {
    key: adapter.key, name: adapter.name, vendor: adapter.vendor, icon: adapter.icon, category: adapter.category,
    costCategory: adapter.costCategory, localOrRemote: adapter.localOrRemote, installed: true, installPath,
    version: version ?? null, runtimeStatus, authStatus, healthStatus, compatibility,
    availableModels: local?.models ?? [], capabilities: [...adapter.capabilities],
    executionModes: [...adapter.executionModes], requiredConfig: adapter.requiredConfig,
    lastVerifiedAt: now().toISOString(), selected: false, enabled: false,
  };
}

export async function discoverInstalledAgents({ adapters = KNOWN_AGENT_ADAPTERS, ...opts } = {}) {
  return Promise.all(adapters.map((adapter) => discoverAdapter(adapter, opts)));
}

const READY_HEALTH = new Set(['available', 'healthy', 'running', 'handoff_ready']);

/** Persist inventory metadata while preserving owner selections/enablement. */
export function syncAgentInventory(db, items) {
  const nowIso = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT INTO agent_integrations (
      agent_key, display_name, vendor, category, cost_category, local_or_remote, installed, install_path, version,
      runtime_status, auth_status, health_status, compatibility, available_models_json, capabilities_json,
      execution_modes_json, required_config, metadata_json, last_verified_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(agent_key) DO UPDATE SET
      display_name=excluded.display_name, vendor=excluded.vendor, category=excluded.category,
      cost_category=excluded.cost_category, local_or_remote=excluded.local_or_remote, installed=excluded.installed,
      install_path=excluded.install_path, version=excluded.version, runtime_status=excluded.runtime_status,
      auth_status=excluded.auth_status, health_status=excluded.health_status, compatibility=excluded.compatibility,
      available_models_json=excluded.available_models_json, capabilities_json=excluded.capabilities_json,
      execution_modes_json=excluded.execution_modes_json, required_config=excluded.required_config,
      metadata_json=excluded.metadata_json, last_verified_at=excluded.last_verified_at, updated_at=excluded.updated_at`);
  for (const a of items) {
    stmt.run(a.key, a.name, a.vendor, a.category, a.costCategory, a.localOrRemote, a.installed ? 1 : 0,
      a.installPath ?? null, a.version ?? null, a.runtimeStatus, a.authStatus, a.healthStatus, a.compatibility,
      JSON.stringify(a.availableModels ?? []), JSON.stringify(a.capabilities ?? []), JSON.stringify(a.executionModes ?? []),
      a.requiredConfig ?? null, JSON.stringify({ icon: a.icon }), a.lastVerifiedAt ?? nowIso, nowIso);
  }
  return listAgentInventory(db);
}

export function listAgentInventory(db) {
  return db.prepare('SELECT * FROM agent_integrations ORDER BY display_name').all().map((r) => ({
    key: r.agent_key, name: r.display_name, vendor: r.vendor, category: r.category, icon: r.metadata_json ? (JSON.parse(r.metadata_json).icon ?? null) : null,
    costCategory: r.cost_category, localOrRemote: r.local_or_remote, installed: Boolean(r.installed),
    installPath: r.install_path, version: r.version, runtimeStatus: r.runtime_status, authStatus: r.auth_status,
    healthStatus: r.health_status, compatibility: r.compatibility,
    availableModels: JSON.parse(r.available_models_json || '[]'), capabilities: JSON.parse(r.capabilities_json || '[]'),
    executionModes: JSON.parse(r.execution_modes_json || '[]'), requiredConfig: r.required_config,
    lastVerifiedAt: r.last_verified_at, selected: Boolean(r.selected), enabled: Boolean(r.enabled),
  }));
}

/** Merge live discovery results with durable owner selections without writing. */
export function mergeSelections(db, items) {
  const rows = new Map(db.prepare('SELECT agent_key, selected, enabled FROM agent_integrations').all().map((r) => [r.agent_key, r]));
  return items.map((item) => ({ ...item, selected: Boolean(rows.get(item.key)?.selected), enabled: Boolean(rows.get(item.key)?.enabled) }));
}

/**
 * Save checkbox selections after discovery. Only selected, ready agents become
 * enabled; selecting an installed but unauthenticated/stopped agent persists
 * registration without falsely granting execution permission.
 */
export function saveAgentSelections(db, selectedKeys, discoveredItems) {
  const keys = new Set(Array.isArray(selectedKeys) ? selectedKeys : []);
  const byKey = new Map(discoveredItems.map((a) => [a.key, a]));
  for (const key of keys) if (!byKey.has(key)) throw new Error(`unknown discovered agent '${key}'`);
  syncAgentInventory(db, discoveredItems);
  const rows = listAgentInventory(db);
  const update = db.prepare(`UPDATE agent_integrations SET selected = ?, enabled = ?, updated_at = ? WHERE agent_key = ?`);
  const nowIso = new Date().toISOString();
  const result = [];
  for (const row of rows) {
    const selected = keys.has(row.key);
    const ready = READY_HEALTH.has(row.healthStatus) && ['compatible', 'handoff_only'].includes(row.compatibility);
    const enabled = selected && ready;
    update.run(selected ? 1 : 0, enabled ? 1 : 0, nowIso, row.key);
    result.push({ ...row, selected, enabled });
  }
  db.prepare('INSERT INTO audit_events (id, action, payload_json) VALUES (?,?,?)').run(
    `ae_${randomUUID().slice(0, 8)}`, 'agents.selection_saved',
    JSON.stringify({ selected: [...keys], enabled: result.filter((r) => r.enabled).map((r) => r.key) }),
  );
  return result;
}

export function setAgentEnabled(db, key, enabled) {
  const row = db.prepare('SELECT * FROM agent_integrations WHERE agent_key = ?').get(key);
  if (!row) throw new Error(`agent '${key}' is not registered`);
  if (enabled && (!row.installed || !READY_HEALTH.has(row.health_status))) throw new Error(`agent '${key}' is not ready (health: ${row.health_status})`);
  if (enabled && !row.selected) throw new Error(`select and save agent '${key}' before enabling it`);
  db.prepare('UPDATE agent_integrations SET enabled = ?, updated_at = ? WHERE agent_key = ?').run(enabled ? 1 : 0, new Date().toISOString(), key);
  return listAgentInventory(db).find((r) => r.key === key);
}

export function removeAgentRegistration(db, key) {
  const row = db.prepare('SELECT agent_key FROM agent_integrations WHERE agent_key = ?').get(key);
  if (!row) return { removed: false };
  db.prepare('DELETE FROM project_agent_availability WHERE agent_key = ?').run(key);
  db.prepare('DELETE FROM agent_integrations WHERE agent_key = ?').run(key);
  return { removed: true, key };
}

// ---------------------------------------------------------------------------
// Honest manual handoff workflow (DeepSeek Harness and any interactive agent)
// ---------------------------------------------------------------------------

// Contract for exporting one stored handoff as a portable Markdown document.
// The export covers the handoff record only: it never adds repository paths,
// workspace paths, filesystem locations, credentials or provider session data.
export const HANDOFF_EXPORT_MIME = 'text/markdown; charset=utf-8';
export const HANDOFF_EXPORT_MAX_BYTES = 1_000_000;

// Single-line metadata is rendered inside a Markdown code span whose backtick
// delimiter is longer than any run in the value, so project names and similar
// stored text cannot open a heading, link, table or HTML block.
function handoffInlineCode(value, fallback = 'not recorded') {
  const text = typeof value === 'string' ? value : value == null ? '' : String(value);
  const singleLine = text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!singleLine) return fallback;
  const longest = (singleLine.match(/`+/g) ?? []).reduce((n, run) => Math.max(n, run.length), 0);
  const delimiter = '`'.repeat(longest + 1);
  const pad = singleLine.startsWith('`') || singleLine.endsWith('`') ? ' ' : '';
  return `${delimiter}${pad}${singleLine}${pad}${delimiter}`;
}

// Verbatim handoff content is placed in a fenced code block whose closing
// fence is longer than any backtick run inside it, and always starts on its
// own line. Embedded ``` or longer runs therefore cannot close the block.
function handoffFencedBlock(value) {
  const body = typeof value === 'string' ? value : String(value ?? '');
  const longest = (body.match(/`+/g) ?? []).reduce((n, run) => Math.max(n, run.length), 0);
  const fence = '`'.repeat(Math.max(3, longest + 1));
  const lineBreak = body.endsWith('\n') ? '' : '\n';
  return `${fence}\n${body}${lineBreak}${fence}`;
}

function buildHandoffMarkdown(row) {
  let pkg;
  try {
    pkg = JSON.parse(row.task_package_json);
  } catch {
    throw new Error('handoff task package is unreadable');
  }
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) throw new Error('handoff task package is unreadable');

  const project = pkg.project && typeof pkg.project === 'object' && !Array.isArray(pkg.project) ? pkg.project : {};
  const task = typeof pkg.task === 'string' ? pkg.task : '';
  const instructions = Array.isArray(pkg.instructions)
    ? pkg.instructions.filter((line) => typeof line === 'string')
    : [];
  const scopeWarning = typeof pkg.scopeWarning === 'string' && pkg.scopeWarning.trim()
    ? pkg.scopeWarning
    : 'No scope warning was recorded in this task package.';
  const hasResult = typeof row.result_text === 'string';

  const lines = [
    `# Manual handoff — ${handoffInlineCode(row.id, 'handoff')}`,
    '',
    '> **Manual handoff — no automation.** This document records an owner-initiated, interactive handoff exported from Shall Control Center. Shall did not execute this task in the provider and does not claim automated access to it. The owner opens the provider, carries the task over by hand and imports the result explicitly.',
    '',
    '## Details',
    '',
    `- **Handoff id:** ${handoffInlineCode(row.id)}`,
    `- **Format:** ${handoffInlineCode(pkg.format)}`,
    `- **Status:** ${handoffInlineCode(row.status)}`,
    `- **Provider:** ${handoffInlineCode(pkg.provider ?? row.agent_key)}`,
    `- **Mode:** ${handoffInlineCode(pkg.mode)}`,
    `- **Project id:** ${handoffInlineCode(row.project_id)}`,
    `- **Project name:** ${handoffInlineCode(project.name)}`,
    `- **Created at:** ${handoffInlineCode(pkg.createdAt ?? row.created_at)}`,
    `- **Updated at:** ${handoffInlineCode(row.updated_at)}`,
    `- **Imported at:** ${row.imported_at ? handoffInlineCode(row.imported_at) : 'not imported'}`,
    '',
    '## Task',
    '',
    'The owner-authored task is reproduced verbatim below.',
    '',
    handoffFencedBlock(task),
    '',
    '## Instructions',
    '',
    ...(instructions.length
      ? instructions.map((line, index) => `${index + 1}. ${handoffInlineCode(line)}`)
      : ['No instructions were recorded in this task package.']),
    '',
    '## Scope warning',
    '',
    handoffFencedBlock(scopeWarning),
    '',
    '## Imported result',
    '',
    ...(hasResult
      ? [
        'The owner-imported result is reproduced verbatim below. It was supplied by the owner and has not been executed, verified or endorsed by Shall Control Center.',
        '',
        handoffFencedBlock(row.result_text),
      ]
      : ['No result has been imported for this handoff.']),
    '',
    '---',
    '',
    'Exported from the stored handoff record only. The exporter adds no repository path, workspace path, filesystem location, credential or provider session data. Sections marked verbatim contain owner-supplied text and may contain anything the owner or the provider wrote.',
    '',
  ];
  return lines.join('\n');
}

export class HandoffService {
  constructor(db) { this.db = db; }

  create({ projectId, agentKey = 'deepseek', promptText, repositoryId = null, mode = 'ask' }) {
    if (!projectId) throw new Error('projectId is required for a handoff');
    if (!promptText?.trim()) throw new Error('promptText is required for a handoff');
    const project = this.db.prepare('SELECT p.id, p.name, p.workspace_id, p.repo_path FROM projects p WHERE p.id = ?').get(projectId);
    if (!project) throw new Error(`project '${projectId}' not found`);
    const agent = this.db.prepare('SELECT * FROM agent_integrations WHERE agent_key = ?').get(agentKey);
    if (agentKey === 'deepseek' && (!agent || !agent.installed)) {
      // DeepSeek may be used before Save as a handoff, but only when it was
      // actually discovered. Never fabricate availability.
      throw new Error('DeepSeek Harness has not been discovered/registered yet');
    }
    const id = `ho_${randomUUID().slice(0, 10)}`;
    const nowIso = new Date().toISOString();
    const pkg = {
      format: 'shall-handoff-v1', id, provider: agentKey, mode,
      project: { id: project.id, name: project.name },
      task: promptText.trim(),
      instructions: [
        'Open the provider application and start a new conversation in the intended project context.',
        'Paste this structured task package, including all constraints and acceptance criteria.',
        'Work interactively in the provider. Automated execution is not claimed for this handoff.',
        'Return the result here through Import result; it is stored against this explicit project.',
      ],
      scopeWarning: 'Include only information the provider is authorized to receive. Handoffs are manual and owner-initiated.',
      createdAt: nowIso,
    };
    this.db.prepare(`INSERT INTO agent_handoffs (id, project_id, agent_key, status, task_package_json, created_at, updated_at)
                     VALUES (?,?,?,'ready',?,?,?)`).run(id, project.id, agentKey, JSON.stringify(pkg), nowIso, nowIso);
    this.db.prepare('INSERT INTO audit_events (id, action, payload_json) VALUES (?,?,?)').run(
      `ae_${randomUUID().slice(0, 8)}`, 'handoff.created', JSON.stringify({ id, projectId: project.id, agentKey, mode }),
    );
    return { id, projectId: project.id, agentKey, status: 'ready', package: pkg, createdAt: nowIso, updatedAt: nowIso, resultText: null };
  }

  get(id, projectId) {
    const row = this.db.prepare('SELECT * FROM agent_handoffs WHERE id = ?').get(id);
    if (!row || (projectId && row.project_id !== projectId)) return null;
    return this.#view(row);
  }

  list(projectId) {
    if (!projectId) throw new Error('projectId is required to list handoffs');
    return this.db.prepare('SELECT * FROM agent_handoffs WHERE project_id = ? ORDER BY created_at DESC LIMIT 100').all(projectId).map((r) => this.#view(r));
  }

  summary(projectId) {
    if (!projectId) throw new Error('projectId is required for a handoff summary');
    const counts = { ready: 0, imported: 0, cancelled: 0 };
    const latest = { createdAt: null, updatedAt: null, importedAt: null };
    let total = 0;
    const rows = this.db.prepare(`
      SELECT status, COUNT(*) AS count,
             MAX(created_at) AS latest_created_at,
             MAX(updated_at) AS latest_updated_at,
             MAX(imported_at) AS latest_imported_at
      FROM agent_handoffs
      WHERE project_id = ?
      GROUP BY status
    `).all(projectId);
    for (const row of rows) {
      const count = Number(row.count);
      total += count;
      if (Object.hasOwn(counts, row.status)) counts[row.status] = count;
      if (row.latest_created_at && (!latest.createdAt || row.latest_created_at > latest.createdAt)) latest.createdAt = row.latest_created_at;
      if (row.latest_updated_at && (!latest.updatedAt || row.latest_updated_at > latest.updatedAt)) latest.updatedAt = row.latest_updated_at;
      if (row.latest_imported_at && (!latest.importedAt || row.latest_imported_at > latest.importedAt)) latest.importedAt = row.latest_imported_at;
    }
    return { projectId, total, counts, latest };
  }

  exportMarkdown(id, { projectId } = {}) {
    if (!projectId) throw new Error('projectId is required to export a handoff');
    const row = this.db.prepare('SELECT * FROM agent_handoffs WHERE id = ?').get(id);
    if (!row || row.project_id !== projectId) throw new Error('handoff not found in the explicit project');
    const markdown = buildHandoffMarkdown(row);
    const bytes = Buffer.byteLength(markdown, 'utf8');
    if (bytes > HANDOFF_EXPORT_MAX_BYTES) {
      throw new Error(`handoff export exceeds the ${HANDOFF_EXPORT_MAX_BYTES} byte limit (${bytes} bytes)`);
    }
    const safeId = String(row.id).replace(/[^A-Za-z0-9._-]/g, '_');
    return {
      filename: `shall-handoff-${safeId}.md`,
      mime: HANDOFF_EXPORT_MIME,
      markdown,
      bytes,
      sha256: createHash('sha256').update(markdown, 'utf8').digest('hex'),
    };
  }

  importResult(id, { projectId, resultText, replace = false }) {
    const row = this.db.prepare('SELECT * FROM agent_handoffs WHERE id = ?').get(id);
    if (!row || row.project_id !== projectId) throw new Error('handoff not found in the explicit project');
    if (row.status === 'cancelled') throw new Error('cannot import a cancelled handoff');
    if (typeof resultText !== 'string' || !resultText.trim()) throw new Error('resultText is required');
    if (resultText.length > 500_000) throw new Error('resultText exceeds the 500,000 character limit');
    // Re-importing the exact same text is a no-op (no new audit event, no new
    // imported_at). Replacing an existing result with different text must be
    // an explicit owner decision so the audit trail remains trustworthy.
    if (row.status === 'imported' && typeof row.result_text === 'string') {
      if (row.result_text === resultText) return this.get(id, projectId);
      if (replace !== true) throw new Error('handoff already has an imported result; pass replace: true to replace it');
    }
    const nowIso = new Date().toISOString();
    const previousSha256 = row.status === 'imported' && typeof row.result_text === 'string'
      ? createHash('sha256').update(row.result_text).digest('hex')
      : null;
    this.db.prepare("UPDATE agent_handoffs SET result_text = ?, status = 'imported', imported_at = ?, updated_at = ? WHERE id = ?")
      .run(resultText, nowIso, nowIso, id);
    const auditPayload = {
      id, projectId, chars: resultText.length,
      sha256: createHash('sha256').update(resultText).digest('hex'),
      replaced: previousSha256 !== null,
    };
    if (previousSha256 !== null) auditPayload.previousSha256 = previousSha256;
    this.db.prepare('INSERT INTO audit_events (id, action, payload_json) VALUES (?,?,?)').run(
      `ae_${randomUUID().slice(0, 8)}`, 'handoff.result_imported', JSON.stringify(auditPayload),
    );
    return this.get(id, projectId);
  }

  cancel(id, projectId) {
    const row = this.db.prepare('SELECT * FROM agent_handoffs WHERE id = ?').get(id);
    if (!row || row.project_id !== projectId) throw new Error('handoff not found in the explicit project');
    if (row.status !== 'ready') throw new Error(`cannot cancel a handoff in status ${row.status}`);
    const nowIso = new Date().toISOString();
    this.db.prepare("UPDATE agent_handoffs SET status = 'cancelled', updated_at = ? WHERE id = ?").run(nowIso, id);
    return this.get(id, projectId);
  }

  #view(row) {
    return {
      id: row.id, projectId: row.project_id, agentKey: row.agent_key, status: row.status,
      package: JSON.parse(row.task_package_json), resultText: row.result_text,
      createdAt: row.created_at, updatedAt: row.updated_at, importedAt: row.imported_at,
    };
  }
}
