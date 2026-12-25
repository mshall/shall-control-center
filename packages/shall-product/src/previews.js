// V5 Managed Preview / Computer Use — explicit scope, control ownership, manual
// takeover/handover and append-only events. No UI stream/automation claimed.
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, existsSync, statSync, readFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';

const now = () => new Date().toISOString();
export const PREVIEW_KINDS = ['browser','desktop','mobile_emulator','terminal','code_editor'];
export const PREVIEW_CLASSIFICATIONS = ['project_internal','project_confidential','local_only'];
export const DEFAULT_CHROME_CANDIDATES = Object.freeze({
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
  linux: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
  win32: [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ],
});

/** Explicit SHALL_CHROME_PATH wins; otherwise pick the first installed platform candidate. */
export function resolveChromePath({ env = process.env, platform = process.platform, exists = existsSync } = {}) {
  if (env.SHALL_CHROME_PATH) return env.SHALL_CHROME_PATH;
  const candidates = DEFAULT_CHROME_CANDIDATES[platform] ?? [];
  return candidates.find((candidate) => exists(candidate)) ?? candidates[0] ?? null;
}

// ---------------------------------------------------------------------------
// CDP egress host guard (pure; shared by the navigate/click runner and the
// bounded script runner).
//
// Two complementary layers enforce this preview session's allowlist:
//   * Fetch.requestPaused: every request Chrome pauses (HTTP(S) subresources,
//     and any ws:/wss: URL it reports) is checked by previewRequestAllowed()
//     and failed closed with BlockedByClient when it does not match. Other
//     schemes (file:, data:, blob:, chrome:, ftp:, ...), URL credentials,
//     wildcard entries, and unlisted hosts (including loopback, link-local
//     and other private addresses) are refused.
//   * Network.setBlockedURLs BlockPattern: Chromium's Fetch domain does not
//     pause WebSocket handshakes, so previewWebSocketBlockPatterns() supplies
//     exact allow rules for authorized ws/wss destinations followed by
//     catch-all block rules for both schemes. The legacy urls block patterns
//     stay in the same request, so a Chrome that ignores BlockPattern blocks
//     every WebSocket (fail closed) instead of allowing it.
//
// Port policy (applied identically to http/https/ws/wss):
//   * a hostname-only entry keeps its historical host-wide meaning (any port);
//   * a `host:port` entry additionally requires that exact effective port;
//   * an origin entry (https://host[:port] / wss://host[:port], or the
//     insecure http:// / ws:// family) matches the host, the effective port
//     and the secure/insecure family only. ws defaults to 80, wss to 443.
// Loopback/private hosts are refused unless the session names that exact host
// in its allowlist (e.g. an explicitly authorized local dev origin).
// ---------------------------------------------------------------------------
export const PREVIEW_EGRESS_PROTOCOLS = Object.freeze(['http:', 'https:', 'ws:', 'wss:']);
const PREVIEW_EGRESS_DEFAULT_PORT = Object.freeze({ 'http:': '80', 'https:': '443', 'ws:': '80', 'wss:': '443' });
const previewHostKey = (value) => String(value).toLowerCase().replace(/^\[|\]$/g, '');

// One normalized allowlist entry: exact host, optional bound port and,
// for origin entries, the secure/insecure family (null = either family).
function previewAllowlistEntry(raw) {
  if (typeof raw !== 'string') return null;
  const entry = raw.trim().toLowerCase();
  if (!entry || entry.includes('*') || entry.includes('@')) return null; // no wildcards, no credentials
  if (entry.includes('://')) {
    let origin;
    try { origin = new URL(entry); } catch { return null; }
    if (!PREVIEW_EGRESS_PROTOCOLS.includes(origin.protocol)) return null;
    if (origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/') return null;
    return {
      host: previewHostKey(origin.hostname),
      port: origin.port || PREVIEW_EGRESS_DEFAULT_PORT[origin.protocol],
      secure: origin.protocol === 'https:' || origin.protocol === 'wss:',
    };
  }
  if (!/^(\[[^\]]+\]|[^:]+)(?::\d{1,5})?$/.test(entry)) {
    return { host: previewHostKey(entry), port: null, secure: null }; // e.g. ::1 (host-wide semantics)
  }
  let parsed;
  try { parsed = new URL(`http://${entry}`); } catch { return null; }
  if (parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') return null;
  return { host: previewHostKey(parsed.hostname), port: parsed.port || null, secure: null };
}

/** True when `rawUrl` may be requested by a preview browser with this allowlist. */
export function previewRequestAllowed(rawUrl, allowedHosts = []) {
  let url;
  try { url = new URL(String(rawUrl)); } catch { return false; }
  if (!PREVIEW_EGRESS_PROTOCOLS.includes(url.protocol)) return false;
  if (url.username || url.password) return false;
  const host = previewHostKey(url.hostname);
  if (!host) return false;
  const port = url.port || PREVIEW_EGRESS_DEFAULT_PORT[url.protocol];
  const secure = url.protocol === 'https:' || url.protocol === 'wss:';
  const entries = Array.isArray(allowedHosts) ? allowedHosts : [];
  for (const raw of entries) {
    const entry = previewAllowlistEntry(raw);
    if (!entry || !entry.host || entry.host !== host) continue;
    if (entry.secure !== null && entry.secure !== secure) continue;
    if (entry.port !== null && entry.port !== port) continue;
    return true;
  }
  return false;
}

/**
 * Chromium's Fetch interception does not pause WebSocket handshakes, so the
 * same allowlist is also installed as Network.setBlockedURLs BlockPattern
 * rules: an exact allow pattern per authorized ws/wss destination
 * (block:false, evaluated first) followed by catch-all block rules for both
 * WebSocket schemes. Host/port/secure-family semantics are identical to
 * previewRequestAllowed(); everything not named in the allowlist — including
 * loopback/private hosts — matches only the blocking rules.
 */
export function previewWebSocketBlockPatterns(allowedHosts = []) {
  const patterns = [];
  const entries = Array.isArray(allowedHosts) ? allowedHosts : [];
  for (const raw of entries) {
    const entry = previewAllowlistEntry(raw);
    if (!entry || !entry.host) continue;
    // URLPattern has no IPv6-literal hostname syntax: an IPv6 allowlisted host gets no
    // allow pattern and stays caught by the fail-closed block-all rules below.
    if (entry.host.includes(':')) continue;
    const port = entry.port ?? '*';
    const schemes = entry.secure === true ? ['wss'] : entry.secure === false ? ['ws'] : ['ws', 'wss'];
    for (const scheme of schemes) patterns.push({ urlPattern: `${scheme}://${entry.host}:${port}/*`, block: false });
  }
  patterns.push({ urlPattern: 'ws://*:*/*', block: true }, { urlPattern: 'wss://*:*/*', block: true });
  return patterns;
}

function pushBlockedUrl(blocked, rawUrl) {
  try { blocked.push(new URL(String(rawUrl)).href); } catch { blocked.push(String(rawUrl ?? '').slice(0, 500)); }
}

// Chromium's Fetch domain does not pause WebSocket handshakes. Install the
// same allowlist through Network.setBlockedURLs BlockPattern rules before the
// first navigation; if the running Chrome does not support BlockPattern,
// fall back to blocking every WebSocket (fail closed).
async function installWebSocketEgressGuard(send, allowedHosts, sessionId) {
  await send('Network.enable', {}, sessionId);
  try {
    // BlockPattern rules take precedence over the legacy urls wildcard; a
    // Chrome that does not understand urlPatterns still blocks every ws/wss.
    await send('Network.setBlockedURLs', {
      urlPatterns: previewWebSocketBlockPatterns(allowedHosts),
      urls: ['ws://*', 'wss://*'],
    }, sessionId);
  } catch {
    try { await send('Network.setBlockedURLs', { urls: ['ws://*', 'wss://*'] }, sessionId); }
    catch { throw new Error('preview browser could not install the websocket host guard'); }
  }
}

const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};
const list = (value, name, max = 100) => {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > max || value.some((v) => typeof v !== 'string' || !v.trim() || v.length > 500)) throw new Error(`${name} must be an array of non-empty strings`);
  return [...new Set(value.map((v) => v.trim()))];
};
function runChromeCapture({ chromePath, url, width, height, filePath, profileDir, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const args = ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', `--user-data-dir=${profileDir}`, `--window-size=${width},${height}`, `--screenshot=${filePath}`, '--virtual-time-budget=4000', url];
    let stderr = ''; let child;
    try { child = spawn(chromePath, args, { stdio: ['ignore', 'ignore', 'pipe'] }); }
    catch (error) { reject(error); return; }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* already gone */ } reject(new Error(`preview capture timed out after ${timeoutMs}ms`)); }, timeoutMs);
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-2000); });
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && existsSync(filePath)) resolve(); else reject(new Error(`Chrome capture failed (exit ${code}): ${stderr.slice(-400)}`));
    });
  });
}
async function runBrowserAction({ chromePath, url, selector = null, allowedHosts = [], timeoutMs = 20000 }) {
  const profile = mkdtempSync(join(tmpdir(), 'shall-preview-action-')); let child = null; let ws = null; let stderr = ''; let timer = null;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const work = (async () => {
    child = spawn(chromePath, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-2000); });
    for (let i = 0; i < 120 && !existsSync(join(profile, 'DevToolsActivePort')); i += 1) { if (child.exitCode != null) break; await sleep(50); }
    const lines = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').trim().split('\n');
    ws = new WebSocket(`ws://127.0.0.1:${lines[0]}${lines[1]}`);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('preview browser connection failed')); });
    let seq = 0; const pending = new Map(); const blocked = [];
    const dispatch = (method, params = {}, sessionId = null) => { ws.send(JSON.stringify({ id: ++seq, method, params, ...(sessionId ? { sessionId } : {}) })); };
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.method === 'Network.webSocketCreated') {
        if (!previewRequestAllowed(message.params?.url, allowedHosts)) pushBlockedUrl(blocked, message.params?.url);
        return;
      }
      if (message.method === 'Fetch.requestPaused') {
        const { requestId, request } = message.params || {};
        if (previewRequestAllowed(request?.url, allowedHosts)) dispatch('Fetch.continueRequest', { requestId }, message.sessionId);
        else { pushBlockedUrl(blocked, request?.url); dispatch('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, message.sessionId); }
        return;
      }
      if (message.id && pending.has(message.id)) { const { resolve, reject } = pending.get(message.id); pending.delete(message.id); message.error ? reject(new Error(message.error.message)) : resolve(message.result); }
    };
    const send = (method, params = {}, sessionId = null) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId); await send('Runtime.enable', {}, sessionId); await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] }, sessionId);
    await installWebSocketEgressGuard(send, allowedHosts, sessionId);
    await send('Page.navigate', { url }, sessionId);
    for (let i = 0; i < 80; i += 1) { await sleep(100); const r = await send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true }, sessionId); if (r.result?.value === 'complete') break; }
    await sleep(300);
    if (selector) {
      const expression = `(()=>{try{const el=document.querySelector(${JSON.stringify(selector)});if(!el)return {ok:false,error:'selector did not match any element'};el.click();return {ok:true};}catch(e){return {ok:false,error:'invalid selector: '+e.message};}})()`;
      const clicked = await send('Runtime.evaluate', { expression, returnByValue: true }, sessionId);
      if (!clicked.result?.value?.ok) throw new Error(clicked.result?.value?.error || 'preview click failed');
      await sleep(600);
      for (let i = 0; i < 40; i += 1) { const r = await send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true }, sessionId); if (r.result?.value === 'complete') break; await sleep(100); }
    }
    const info = await send('Runtime.evaluate', { expression: 'JSON.stringify({url:location.href,title:document.title,text:(document.body?.innerText||"").slice(0,240)})', returnByValue: true }, sessionId);
    const parsed = JSON.parse(info.result?.value || '{}');
    return { url: parsed.url, title: parsed.title, textSnippet: parsed.text ?? null, blockedRequests: blocked.slice(0, 50) };
  })();
  try {
    return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`preview browser action timed out after ${timeoutMs}ms`)), timeoutMs); })]);
  } catch (error) {
    throw new Error(`${error.message}${stderr ? ` :: ${stderr.slice(-300)}` : ''}`);
  } finally {
    if (timer) clearTimeout(timer); work.catch(() => {});
    try { ws?.close(); } catch { /* already closed */ }
    try { child?.kill('SIGKILL'); } catch { /* already gone */ }
    await sleep(120);
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* best effort cleanup */ }
  }
}
async function runBrowserSteps({ chromePath, startUrl, steps, allowedHosts = [], timeoutMs = 30000 }) {
  const profile = mkdtempSync(join(tmpdir(), 'shall-preview-script-')); let child = null; let ws = null; let stderr = ''; let timer = null;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const work = (async () => {
    child = spawn(chromePath, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-2000); });
    for (let i = 0; i < 120 && !existsSync(join(profile, 'DevToolsActivePort')); i += 1) { if (child.exitCode != null) break; await sleep(50); }
    const lines = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').trim().split('\n');
    ws = new WebSocket(`ws://127.0.0.1:${lines[0]}${lines[1]}`);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('preview browser connection failed')); });
    let seq = 0; const pending = new Map(); const blocked = [];
    const dispatch = (method, params = {}, sessionId = null) => { ws.send(JSON.stringify({ id: ++seq, method, params, ...(sessionId ? { sessionId } : {}) })); };
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.method === 'Network.webSocketCreated') {
        if (!previewRequestAllowed(message.params?.url, allowedHosts)) pushBlockedUrl(blocked, message.params?.url);
        return;
      }
      if (message.method === 'Fetch.requestPaused') {
        const { requestId, request } = message.params || {};
        if (previewRequestAllowed(request?.url, allowedHosts)) dispatch('Fetch.continueRequest', { requestId }, message.sessionId);
        else { pushBlockedUrl(blocked, request?.url); dispatch('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, message.sessionId); }
        return;
      }
      if (message.id && pending.has(message.id)) { const { resolve, reject } = pending.get(message.id); pending.delete(message.id); message.error ? reject(new Error(message.error.message)) : resolve(message.result); }
    };
    const send = (method, params = {}, sessionId = null) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId); await send('Runtime.enable', {}, sessionId); await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] }, sessionId);
    await installWebSocketEgressGuard(send, allowedHosts, sessionId);
    const waitReady = async () => { for (let i = 0; i < 80; i += 1) { const r = await send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true }, sessionId); if (r.result?.value === 'complete') return; await sleep(100); } };
    await send('Page.navigate', { url: startUrl }, sessionId); await sleep(200); await waitReady(); await sleep(250);
    for (const step of steps) {
      if (step.type === 'navigate') { await send('Page.navigate', { url: step.url }, sessionId); await sleep(150); await waitReady(); await sleep(300); }
      else if (step.type === 'click') {
        const expression = `(()=>{try{const el=document.querySelector(${JSON.stringify(step.selector)});if(!el)return {ok:false,error:'selector did not match any element'};el.click();return {ok:true};}catch(e){return {ok:false,error:'invalid selector: '+e.message};}})()`;
        const clicked = await send('Runtime.evaluate', { expression, returnByValue: true }, sessionId);
        if (!clicked.result?.value?.ok) throw new Error(clicked.result?.value?.error || 'preview click failed');
        await sleep(500); await waitReady();
      } else if (step.type === 'fill') {
        const expression = `(()=>{try{const el=document.querySelector(${JSON.stringify(step.selector)});if(!el)return {ok:false,error:'selector did not match any element'};const proto=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:el instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype;const setter=Object.getOwnPropertyDescriptor(proto,'value')?.set;if(setter)setter.call(el,${JSON.stringify(step.value)});else el.value=${JSON.stringify(step.value)};el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));return {ok:true};}catch(e){return {ok:false,error:e.message};}})()`;
        const filled = await send('Runtime.evaluate', { expression, returnByValue: true }, sessionId);
        if (!filled.result?.value?.ok) throw new Error(filled.result?.value?.error || 'preview fill failed');
        await sleep(180);
      } else if (step.type === 'wait') { await sleep(step.ms); }
    }
    const info = await send('Runtime.evaluate', { expression: 'JSON.stringify({url:location.href,title:document.title,text:(document.body?.innerText||"").slice(0,240)})', returnByValue: true }, sessionId);
    const parsed = JSON.parse(info.result?.value || '{}');
    return { url: parsed.url, title: parsed.title, textSnippet: parsed.text ?? null, blockedRequests: blocked.slice(0, 50) };
  })();
  try {
    return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`preview script timed out after ${timeoutMs}ms`)), timeoutMs); })]);
  } catch (error) {
    throw new Error(`${error.message}${stderr ? ` :: ${stderr.slice(-300)}` : ''}`);
  } finally {
    if (timer) clearTimeout(timer); work.catch(() => {});
    try { ws?.close(); } catch { /* already closed */ }
    try { child?.kill('SIGKILL'); } catch { /* already gone */ }
    await sleep(120);
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* best effort cleanup */ }
  }
}

export class PreviewService {
  constructor(db, { dataDir = null, chromePath = resolveChromePath(), captureRunner = null, actionRunner = null, scriptRunner = null } = {}) {
    this.db = db; this.dataDir = dataDir; this.chromePath = chromePath; this.captureRunner = captureRunner; this.actionRunner = actionRunner; this.scriptRunner = scriptRunner;
  }
  #row(id) { return this.db.prepare('SELECT * FROM preview_sessions WHERE id = ?').get(id) ?? null; }
  #events(id) {
    return this.db.prepare('SELECT * FROM preview_events WHERE session_id = ? ORDER BY created_at ASC, rowid ASC').all(id).map((e) => ({
      id: e.id, sessionId: e.session_id, type: e.type, actor: e.actor, detail: JSON.parse(e.detail_json || '{}'), createdAt: e.created_at,
    }));
  }
  #captures(id) {
    return this.db.prepare('SELECT * FROM preview_captures WHERE session_id = ? ORDER BY captured_at DESC, rowid DESC').all(id).map((r) => this.#captureView(r));
  }
  #actions(id) {
    return this.db.prepare('SELECT * FROM preview_actions WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 100').all(id).map((r) => this.#actionView(r));
  }
  #scriptRuns(id) {
    return this.db.prepare('SELECT * FROM preview_script_runs WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 50').all(id).map((r) => this.#scriptView(r));
  }
  #blockedList(value) {
    try { const parsed = JSON.parse(value || '[]'); return Array.isArray(parsed) ? parsed.map(String).slice(0, 50) : []; } catch { return []; }
  }
  #scriptView(r) {
    return { id: r.id, sessionId: r.session_id, projectId: r.project_id, steps: JSON.parse(r.steps_json || '[]'), status: r.status, finalUrl: r.final_url ?? null, title: r.title ?? null, textSnippet: r.text_snippet ?? null, error: r.error ?? null, blocked: this.#blockedList(r.blocked_json), actor: r.actor, createdAt: r.created_at };
  }
  #actionView(r) {
    return { id: r.id, sessionId: r.session_id, projectId: r.project_id, actionType: r.action_type, target: r.target, status: r.status, finalUrl: r.final_url ?? null, title: r.title ?? null, textSnippet: r.text_snippet ?? null, error: r.error ?? null, blocked: this.#blockedList(r.blocked_json), actor: r.actor, createdAt: r.created_at };
  }
  #captureView(r) {
    return { id: r.id, sessionId: r.session_id, projectId: r.project_id, url: r.url, width: r.width, height: r.height, bytes: r.bytes, capturedAt: r.captured_at, actor: r.actor, createdAt: r.created_at, fileUrl: `/api/v1/previews/captures/${r.id}/file?projectId=${encodeURIComponent(r.project_id)}`, labels: { evidenceType: 'preview_screenshot', liveStream: false }, annotations: this.#captureAnnotations(r.id) };
  }
  #annotationView(r) {
    return { id: r.id, captureId: r.capture_id, sessionId: r.session_id, projectId: r.project_id, xPercent: r.x_percent ?? null, yPercent: r.y_percent ?? null, comment: r.comment, severity: r.severity, status: r.status, author: r.author, actionItemId: r.action_item_id ?? null, createdAt: r.created_at, updatedAt: r.updated_at };
  }
  #captureAnnotations(captureId) {
    return this.db.prepare('SELECT * FROM preview_annotations WHERE capture_id = ? ORDER BY created_at ASC, rowid ASC').all(captureId).map((r) => this.#annotationView(r));
  }
  #view(row, includeEvents = true) {
    if (!row) return null;
    const out = {
      id: row.id, projectId: row.project_id, title: row.title, previewKind: row.preview_kind, environment: row.environment,
      authorizedApplication: row.authorized_application ?? null, authorizedProfile: row.authorized_profile ?? null,
      authorizedDomains: JSON.parse(row.authorized_domains_json || '[]'), allowedOperations: JSON.parse(row.allowed_operations_json || '[]'),
      dataClassification: row.data_classification, status: row.status, controlOwner: row.control_owner, agentName: row.agent_name ?? null,
      currentOperation: row.current_operation ?? null, currentUrl: row.current_url ?? null, startedBy: row.started_by, lastActivityAt: row.last_activity_at,
      endedAt: row.ended_at ?? null, endedReason: row.ended_reason ?? null, createdAt: row.created_at, updatedAt: row.updated_at,
      labels: { recordType: 'preview_control_state', streamingImplemented: false },
      captures: this.#captures(row.id),
      actions: this.#actions(row.id),
      scriptRuns: this.#scriptRuns(row.id),
    };
    if (includeEvents) out.events = this.#events(row.id);
    return out;
  }
  #event(sessionId, type, actor, detail = {}) {
    this.db.prepare('INSERT INTO preview_events (id,session_id,type,actor,detail_json,created_at) VALUES (?,?,?,?,?,?)')
      .run(`pe_${randomUUID().slice(0, 12)}`, sessionId, type, actor || 'owner', JSON.stringify(detail), now());
  }
  createSession({ projectId, title, previewKind = 'browser', environment = 'synthetic', authorizedApplication = null, authorizedProfile = null, authorizedDomains = [], allowedOperations = [], dataClassification = 'project_confidential', agentName = null, currentOperation = null, startedBy = 'owner' } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    if (!PREVIEW_KINDS.includes(previewKind)) throw new Error('invalid preview kind');
    if (!PREVIEW_CLASSIFICATIONS.includes(dataClassification)) throw new Error('invalid data classification');
    const domains = list(authorizedDomains, 'authorizedDomains'); const ops = list(allowedOperations, 'allowedOperations');
    const app = text(authorizedApplication, 'authorizedApplication', 300); const profile = text(authorizedProfile, 'authorizedProfile', 200);
    if (previewKind === 'browser' && !domains.length) throw new Error('browser preview requires at least one authorized domain');
    if (['desktop','mobile_emulator'].includes(previewKind) && !app) throw new Error(`${previewKind} preview requires authorizedApplication`);
    const id = `ps_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare(`INSERT INTO preview_sessions (id,project_id,title,preview_kind,environment,authorized_application,authorized_profile,authorized_domains_json,allowed_operations_json,data_classification,status,control_owner,agent_name,current_operation,started_by,last_activity_at,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, projectId, text(title, 'title', 240, true), previewKind, text(environment, 'environment', 120, true), app, profile, JSON.stringify(domains), JSON.stringify(ops), dataClassification, 'active', 'agent', text(agentName, 'agentName', 160), text(currentOperation, 'currentOperation', 500), startedBy || 'owner', at, at, at);
    this.#event(id, 'started', startedBy || 'owner', { previewKind, environment, authorizedDomains: domains, authorizedApplication: app, authorizedProfile: profile, dataClassification, agentName });
    return this.getSession(id);
  }
  getSession(id) { return this.#view(this.#row(id), true); }
  listSessions({ projectId = null, status = null } = {}) {
    let sql = 'SELECT * FROM preview_sessions WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (status) { sql += ' AND status = ?'; args.push(status); }
    sql += ' ORDER BY last_activity_at DESC LIMIT 300';
    return this.db.prepare(sql).all(...args).map((r) => this.#view(r, false));
  }
  #assertOpen(row) { if (['ended','revoked'].includes(row.status)) throw new Error(`preview session is ${row.status}; control state cannot change`); }
  #touch(id, at) { this.db.prepare('UPDATE preview_sessions SET last_activity_at=?, updated_at=? WHERE id=?').run(at, at, id); }
  takeover(id, { actor = 'owner' } = {}) {
    this.#assertOwnerControlActor(actor);
    const row = this.#row(id); if (!row) throw new Error('preview session not found');
    this.#assertOpen(row); if (row.status === 'paused') throw new Error('preview session is paused; resume before takeover');
    if (row.control_owner === 'owner') throw new Error('owner already controls this preview');
    const at = now(); this.db.prepare("UPDATE preview_sessions SET status='owner_control', control_owner='owner', current_operation=NULL, last_activity_at=?, updated_at=? WHERE id=?").run(at, at, id);
    this.#event(id, 'owner_takeover', actor || 'owner', { previousAgent: row.agent_name ?? null, agentOperationsBlocked: true });
    return this.getSession(id);
  }
  returnControl(id, { actor = 'owner' } = {}) {
    this.#assertOwnerControlActor(actor);
    const row = this.#row(id); if (!row) throw new Error('preview session not found');
    this.#assertOpen(row); if (row.status !== 'owner_control' || row.control_owner !== 'owner') throw new Error('owner does not currently hold control');
    const at = now(); this.db.prepare("UPDATE preview_sessions SET status='active', control_owner='agent', last_activity_at=?, updated_at=? WHERE id=?").run(at, at, id);
    this.#event(id, 'returned_control', actor || 'owner', { agentName: row.agent_name ?? null });
    return this.getSession(id);
  }
  pause(id, { actor = 'owner' } = {}) {
    this.#assertOwnerControlActor(actor);
    const row = this.#row(id); if (!row) throw new Error('preview session not found'); this.#assertOpen(row);
    if (row.status === 'paused') return this.getSession(id);
    this.db.prepare("UPDATE preview_sessions SET status='paused', updated_at=? WHERE id=?").run(now(), id);
    this.#event(id, 'paused', actor || 'owner', { previousStatus: row.status, controlOwner: row.control_owner });
    return this.getSession(id);
  }
  resume(id, { actor = 'owner' } = {}) {
    this.#assertOwnerControlActor(actor);
    const row = this.#row(id); if (!row) throw new Error('preview session not found'); this.#assertOpen(row);
    if (row.status !== 'paused') throw new Error('preview session is not paused');
    const next = row.control_owner === 'owner' ? 'owner_control' : 'active'; const at = now();
    this.db.prepare('UPDATE preview_sessions SET status=?, last_activity_at=?, updated_at=? WHERE id=?').run(next, at, at, id);
    this.#event(id, 'resumed', actor || 'owner', { controlOwner: row.control_owner, status: next });
    return this.getSession(id);
  }
  addInstruction(id, { instruction, actor = 'owner' } = {}) {
    this.#assertOwnerControlActor(actor);
    const row = this.#row(id); if (!row) throw new Error('preview session not found'); this.#assertOpen(row);
    if (row.status === 'paused') throw new Error('preview session is paused; resume before sending an instruction');
    const textValue = text(instruction, 'instruction', 4000, true); const at = now();
    this.db.prepare('UPDATE preview_sessions SET current_operation=?, last_activity_at=?, updated_at=? WHERE id=?').run(textValue.slice(0, 500), at, at, id);
    this.#event(id, 'instruction', actor || 'owner', { instruction: textValue, controlOwner: row.control_owner });
    return this.getSession(id);
  }
  end(id, { actor = 'owner', reason = null } = {}) {
    this.#assertOwnerControlActor(actor);
    const row = this.#row(id); if (!row) throw new Error('preview session not found');
    if (row.status === 'ended') return this.getSession(id);
    if (row.status === 'revoked') throw new Error('revoked preview session cannot be ended');
    const at = now(); this.db.prepare("UPDATE preview_sessions SET status='ended', ended_at=?, ended_reason=?, updated_at=? WHERE id=?").run(at, text(reason, 'reason', 1000), at, id);
    this.#event(id, 'ended', actor || 'owner', { reason });
    return this.getSession(id);
  }
  revoke(id, { reason, actor = 'owner' } = {}) {
    this.#assertOwnerControlActor(actor);
    const row = this.#row(id); if (!row) throw new Error('preview session not found');
    if (row.status === 'revoked') return this.getSession(id);
    const why = text(reason, 'reason', 1000, true); const at = now();
    this.db.prepare("UPDATE preview_sessions SET status='revoked', control_owner='owner', ended_at=?, ended_reason=?, updated_at=? WHERE id=?").run(at, why, at, id);
    this.#event(id, 'revoked', actor || 'owner', { reason: why });
    return this.getSession(id);
  }
  assertAgentCanOperate(id, { agent } = {}) {
    const row = this.#row(id); if (!row) throw new Error('preview session not found');
    if (row.status !== 'active' || row.control_owner !== 'agent') throw new Error(`agent cannot operate: session is ${row.status} with control owner ${row.control_owner}`);
    if (!agent || typeof agent !== 'string' || !agent.trim() || row.agent_name !== agent) throw new Error('agent is not authorized for this preview session');
    return { valid: true, sessionId: id, projectId: row.project_id, agent };
  }
  // Any actor other than the literal 'owner' is an agent-attributed operation
  // and MUST pass the session's agent-control state machine. Owner-attributed
  // operations (the default, used by the local owner UI) keep their existing
  // behaviour. The actor label is NOT an authentication credential: the
  // preview HTTP routes themselves are instance-owner-only; this assertion
  // decides whether an agent-labelled operation is permitted on session state
  // (active + agent control + the session's named agent only).
  #assertActorCanOperate(id, actor) {
    if (actor === undefined || actor === null || actor === 'owner') return;
    if (typeof actor !== 'string' || !actor.trim()) throw new Error('agent is not authorized for this preview session');
    this.assertAgentCanOperate(id, { agent: actor });
  }
  // Control-plane transitions (takeover/pause/resume/end/revoke/instruction)
  // stay owner-only: an agent actor can never change who controls the session.
  #assertOwnerControlActor(actor) {
    if (actor === undefined || actor === null || actor === 'owner') return;
    throw new Error('only the owner may change preview control');
  }
  listActions(id) {
    if (!this.#row(id)) throw new Error('preview session not found');
    return this.#actions(id);
  }
  #authorizedHosts(row) {
    return JSON.parse(row.authorized_domains_json || '[]').map((d) => String(d).toLowerCase());
  }
  #browserTarget(row, url) {
    let target; try { target = new URL(url); } catch { throw new Error('preview URL must be an absolute http(s) URL'); }
    if (!['http:','https:'].includes(target.protocol)) throw new Error('preview URL must be an absolute http(s) URL');
    if (!previewRequestAllowed(target.href, this.#authorizedHosts(row))) throw new Error('preview URL host is not in this session\'s authorized domains');
    return target;
  }
  #browserSession(id, runner = this.actionRunner) {
    const row = this.#row(id); if (!row) throw new Error('preview session not found');
    if (row.preview_kind !== 'browser') throw new Error('browser actions are supported for browser preview sessions only');
    if (!['active','owner_control'].includes(row.status)) throw new Error(`preview session is ${row.status}; action requires an active session`);
    if (!runner && !existsSync(this.chromePath)) throw new Error('Chrome executable not found; set SHALL_CHROME_PATH to enable preview actions');
    return row;
  }
  #recordAction(row, actionType, target, actor, result) {
    const at = now(); const id = `pact_${randomUUID().slice(0, 12)}`;
    this.db.prepare('INSERT INTO preview_actions (id,session_id,project_id,action_type,target,status,final_url,title,text_snippet,error,blocked_json,actor,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id, row.id, row.project_id, actionType, target, 'completed', result.url ?? null, result.title ?? null, result.textSnippet ?? null, null, JSON.stringify(result.blockedRequests || []), actor || 'owner', at);
    this.db.prepare('UPDATE preview_sessions SET current_url=?, last_activity_at=?, updated_at=? WHERE id=?').run(result.url ?? row.current_url ?? null, at, at, row.id);
    return this.#actionView(this.db.prepare('SELECT * FROM preview_actions WHERE id = ?').get(id));
  }
  async navigate(id, { url, actor = 'owner', timeoutMs = 20000 } = {}) {
    const row = this.#browserSession(id); this.#assertActorCanOperate(id, actor); const target = this.#browserTarget(row, url);
    const result = await (this.actionRunner ?? runBrowserAction)({ chromePath: this.chromePath, url: target.href, selector: null, allowedHosts: this.#authorizedHosts(row), timeoutMs });
    if (!result?.url) throw new Error('preview navigation returned no URL');
    const finalUrl = new URL(result.url); this.#browserTarget(row, finalUrl.href);
    return this.#recordAction(row, 'navigate', target.href, actor, { ...result, url: finalUrl.href });
  }
  async click(id, { selector, actor = 'owner', timeoutMs = 20000 } = {}) {
    const row = this.#browserSession(id); this.#assertActorCanOperate(id, actor); const sel = text(selector, 'selector', 300, true);
    if (/[\u0000-\u001f\u007f]/.test(sel)) throw new Error('selector must not contain control characters');
    if (!row.current_url) throw new Error('preview has no current URL; navigate to an authorized page first');
    this.#browserTarget(row, row.current_url);
    const result = await (this.actionRunner ?? runBrowserAction)({ chromePath: this.chromePath, url: row.current_url, selector: sel, allowedHosts: this.#authorizedHosts(row), timeoutMs });
    if (!result?.url) throw new Error('preview click returned no URL');
    const finalUrl = new URL(result.url); this.#browserTarget(row, finalUrl.href);
    return this.#recordAction(row, 'click', sel, actor, { ...result, url: finalUrl.href });
  }
  async runSteps(id, { steps, actor = 'owner', timeoutMs = 30000 } = {}) {
    const row = this.#browserSession(id, this.scriptRunner);
    this.#assertActorCanOperate(id, actor);
    if (!Array.isArray(steps) || steps.length === 0 || steps.length > 12) throw new Error('steps must be an array of 1–12 actions');
    const normalized = []; let hasUrl = Boolean(row.current_url);
    for (let i = 0; i < steps.length; i += 1) {
      const st = steps[i];
      if (!st || typeof st !== 'object' || Array.isArray(st)) throw new Error(`step ${i + 1} must be an object`);
      if (st.type === 'navigate') { const target = this.#browserTarget(row, st.url); normalized.push({ type: 'navigate', url: target.href }); hasUrl = true; }
      else if (st.type === 'click') {
        if (!hasUrl) throw new Error(`step ${i + 1} requires a current URL; include a navigate step first`);
        const sel = text(st.selector, `steps[${i}].selector`, 300, true);
        if (/[\u0000-\u001f\u007f]/.test(sel)) throw new Error(`step ${i + 1} selector must not contain control characters`);
        normalized.push({ type: 'click', selector: sel });
      } else if (st.type === 'fill') {
        if (!hasUrl) throw new Error(`step ${i + 1} requires a current URL; include a navigate step first`);
        const sel = text(st.selector, `steps[${i}].selector`, 300, true);
        if (/[\u0000-\u001f\u007f]/.test(sel)) throw new Error(`step ${i + 1} selector must not contain control characters`);
        if (typeof st.value !== 'string' || st.value.length > 4000) throw new Error(`step ${i + 1} value must be text of at most 4000 characters`);
        normalized.push({ type: 'fill', selector: sel, value: st.value });
      } else if (st.type === 'wait') {
        const ms = Number(st.ms); if (!Number.isInteger(ms) || ms < 0 || ms > 3000) throw new Error(`step ${i + 1} ms must be an integer between 0 and 3000`);
        normalized.push({ type: 'wait', ms });
      } else throw new Error(`step ${i + 1} has an unsupported type`);
    }
    const startUrl = row.current_url || (normalized[0].type === 'navigate' ? normalized[0].url : null);
    if (!startUrl) throw new Error('preview has no current URL; include a navigate step first');
    let result;
    try {
      result = await (this.scriptRunner ?? runBrowserSteps)({ chromePath: this.chromePath, startUrl, steps: normalized, allowedHosts: this.#authorizedHosts(row), timeoutMs });
      if (!result?.url) throw new Error('preview script returned no URL');
      this.#browserTarget(row, result.url);
    } catch (error) {
      this.db.prepare('INSERT INTO preview_script_runs (id,session_id,project_id,steps_json,status,error,blocked_json,actor,created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(`pscript_${randomUUID().slice(0, 12)}`, row.id, row.project_id, JSON.stringify(normalized), 'failed', String(error.message).slice(0, 4000), '[]', actor || 'owner', now());
      throw error;
    }
    const at = now(); const runId = `pscript_${randomUUID().slice(0, 12)}`;
    this.db.prepare('INSERT INTO preview_script_runs (id,session_id,project_id,steps_json,status,final_url,title,text_snippet,blocked_json,actor,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(runId, row.id, row.project_id, JSON.stringify(normalized), 'completed', result.url, result.title ?? null, result.textSnippet ?? null, JSON.stringify(result.blockedRequests || []), actor || 'owner', at);
    this.db.prepare('UPDATE preview_sessions SET current_url=?, last_activity_at=?, updated_at=? WHERE id=?').run(result.url, at, at, row.id);
    return this.#scriptView(this.db.prepare('SELECT * FROM preview_script_runs WHERE id = ?').get(runId));
  }
  listCaptures(id) {
    if (!this.#row(id)) throw new Error('preview session not found');
    return this.#captures(id);
  }
  getCapture(captureId) {
    const r = this.db.prepare('SELECT * FROM preview_captures WHERE id = ?').get(captureId);
    return r ?? null;
  }
  addCaptureAnnotation(captureId, { xPercent = null, yPercent = null, comment, severity = 'medium', author = 'owner' } = {}) {
    const cap = this.getCapture(captureId); if (!cap) throw new Error('preview capture not found');
    if ((xPercent == null) !== (yPercent == null)) throw new Error('xPercent and yPercent must both be provided or both omitted');
    if (xPercent != null) {
      const x = Number(xPercent), y = Number(yPercent);
      if (!Number.isFinite(x) || x < 0 || x > 100 || !Number.isFinite(y) || y < 0 || y > 100) throw new Error('xPercent and yPercent must be between 0 and 100');
    }
    if (!['low','medium','high'].includes(severity)) throw new Error('invalid annotation severity');
    const body = text(comment, 'comment', 4000, true); const at = now(); const id = `pa_${randomUUID().slice(0, 12)}`;
    this.db.prepare('INSERT INTO preview_annotations (id,capture_id,session_id,project_id,x_percent,y_percent,comment,severity,status,author,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(id, captureId, cap.session_id, cap.project_id, xPercent == null ? null : Number(xPercent), yPercent == null ? null : Number(yPercent), body, severity, 'open', author || 'owner', at, at);
    return this.#annotationView(this.db.prepare('SELECT * FROM preview_annotations WHERE id = ?').get(id));
  }
  updateCaptureAnnotation(id, { status } = {}) {
    const row = this.db.prepare('SELECT * FROM preview_annotations WHERE id = ?').get(id); if (!row) throw new Error('preview annotation not found');
    if (!['open','resolved'].includes(status)) throw new Error('annotation status must be open or resolved');
    this.db.prepare('UPDATE preview_annotations SET status=?, updated_at=? WHERE id=?').run(status, now(), id);
    return this.#annotationView(this.db.prepare('SELECT * FROM preview_annotations WHERE id = ?').get(id));
  }
  editCaptureAnnotation(id, { xPercent = null, yPercent = null, comment, severity = 'medium' } = {}) {
    const row = this.db.prepare('SELECT * FROM preview_annotations WHERE id = ?').get(id); if (!row) throw new Error('preview annotation not found');
    if (row.action_item_id) throw new Error('linked preview annotation cannot be edited; review the linked action item instead');
    if ((xPercent == null) !== (yPercent == null)) throw new Error('xPercent and yPercent must both be provided or both omitted');
    if (xPercent != null) {
      const x = Number(xPercent), y = Number(yPercent);
      if (!Number.isFinite(x) || x < 0 || x > 100 || !Number.isFinite(y) || y < 0 || y > 100) throw new Error('xPercent and yPercent must be between 0 and 100');
    }
    if (!['low','medium','high'].includes(severity)) throw new Error('invalid annotation severity');
    const body = text(comment, 'comment', 4000, true);
    this.db.prepare('UPDATE preview_annotations SET x_percent=?, y_percent=?, comment=?, severity=?, updated_at=? WHERE id=?').run(xPercent == null ? null : Number(xPercent), yPercent == null ? null : Number(yPercent), body, severity, now(), id);
    return this.getCaptureAnnotation(id);
  }
  deleteCaptureAnnotation(id) {
    const row = this.db.prepare('SELECT * FROM preview_annotations WHERE id = ?').get(id); if (!row) throw new Error('preview annotation not found');
    if (row.action_item_id) throw new Error('linked preview annotation cannot be deleted; review the linked action item instead');
    this.db.prepare('DELETE FROM preview_annotations WHERE id = ?').run(id);
    return { deleted: true, id };
  }
  getCaptureAnnotation(id) {
    const row = this.db.prepare('SELECT * FROM preview_annotations WHERE id = ?').get(id);
    return row ? this.#annotationView(row) : null;
  }
  linkCaptureAnnotationAction(id, actionItemId) {
    const row = this.db.prepare('SELECT * FROM preview_annotations WHERE id = ?').get(id); if (!row) throw new Error('preview annotation not found');
    if (row.action_item_id) throw new Error('annotation is already linked to an action item');
    this.db.prepare('UPDATE preview_annotations SET action_item_id=?, updated_at=? WHERE id=?').run(text(actionItemId, 'actionItemId', 160, true), now(), id);
    return this.getCaptureAnnotation(id);
  }
  /** Owner-triggered one-shot screenshot capture for an authorized browser preview URL. */
  async capture(id, { url, width = 1280, height = 900, actor = 'owner', timeoutMs = 20000 } = {}) {
    const row = this.#row(id); if (!row) throw new Error('preview session not found');
    this.#assertActorCanOperate(id, actor);
    if (row.preview_kind !== 'browser') throw new Error('screenshot capture is supported for browser preview sessions only');
    if (!['active','owner_control'].includes(row.status)) throw new Error(`preview session is ${row.status}; capture requires an active session`);
    let target; try { target = new URL(url); } catch { throw new Error('preview capture url must be an absolute http(s) URL'); }
    if (!['http:','https:'].includes(target.protocol)) throw new Error('preview capture url must be an absolute http(s) URL');
    const domains = JSON.parse(row.authorized_domains_json || '[]');
    if (!previewRequestAllowed(target.href, domains)) throw new Error('preview capture URL host is not in this session\'s authorized domains');
    if (!Number.isInteger(Number(width)) || Number(width) < 320 || Number(width) > 3840 || !Number.isInteger(Number(height)) || Number(height) < 320 || Number(height) > 2160) throw new Error('capture width/height must be within 320–3840 × 320–2160');
    if (!this.dataDir) throw new Error('preview capture storage is not configured');
    if (!this.captureRunner && !existsSync(this.chromePath)) throw new Error('Chrome executable not found; set SHALL_CHROME_PATH to enable preview captures');
    const captureId = `pc_${randomUUID().slice(0, 12)}`; const sessionDir = join(this.dataDir, 'previews', id); const filePath = join(sessionDir, `${captureId}.png`); const profileDir = join(sessionDir, `profile-${captureId}`);
    mkdirSync(sessionDir, { recursive: true });
    try {
      await (this.captureRunner ?? runChromeCapture)({ chromePath: this.chromePath, url: target.href, width: Number(width), height: Number(height), filePath, profileDir, timeoutMs });
      if (!existsSync(filePath)) throw new Error('preview capture produced no screenshot file');
      const bytes = statSync(filePath).size; if (bytes === 0) throw new Error('preview capture produced an empty screenshot file');
      const at = now(); const rel = join('previews', id, `${captureId}.png`);
      this.db.prepare('INSERT INTO preview_captures (id,session_id,project_id,url,file_path,width,height,bytes,captured_at,actor,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(captureId, id, row.project_id, target.href, rel, Number(width), Number(height), bytes, at, actor || 'owner', at);
      this.db.prepare('UPDATE preview_sessions SET last_activity_at=?, updated_at=? WHERE id=?').run(at, at, id);
      return this.#captureView(this.getCapture(captureId));
    } finally { try { rmSync(profileDir, { recursive: true, force: true }); } catch { /* best effort cleanup */ } }
  }
}
