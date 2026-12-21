// Shall Remote Relay (V3.0) — an authenticated private edge for the single
// authoritative local runtime. It NEVER calls createApp(), never owns a queue,
// scheduler, worker or second database of execution state.
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { pathToFileURL } from 'node:url';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { renderShallLogo, shallLogoCss } from '../../../brand/shall-53B/shall-logo.js';
import { openStore } from '@shall/shall-store';
import {
  assertPrivateBind, remoteAuth, authorizeRemoteRequest, requiredRemotePermission,
  verifyRemoteSession, parseCookieHeader, REMOTE_SESSION_COOKIE,
} from '@shall/shall-remote';
import { registerQrPairingRoutes } from './qr-pairing.js';

export function resolveRuntimeUrl(env = process.env) {
  const raw = env.SHALL_RUNTIME_URL ?? `http://127.0.0.1:${env.SHALL_RUNTIME_PORT ?? 3995}`;
  const url = new URL(raw);
  if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(url.hostname) && !/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(url.hostname) && !/^10\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\./.test(url.hostname)) {
    throw new Error('SHALL_RUNTIME_URL must point to the loopback or a private-network runtime');
  }
  if (url.username || url.password) throw new Error('SHALL_RUNTIME_URL must not contain credentials');
  return url.origin;
}

export function resolveRelayDbPath(env = process.env) {
  if (env.SHALL_DB_PATH) return resolve(env.SHALL_DB_PATH);
  let root;
  if (env.SHALL_DATA_DIR) root = resolve(env.SHALL_DATA_DIR);
  else if (process.platform === 'darwin') root = join(homedir(), 'Library', 'Application Support', 'shall-control-center', 'data');
  else if (process.platform === 'win32') root = join(env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'shall-control-center', 'data');
  else root = join(env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'shall-control-center', 'data');
  return join(root, 'shall-control-center.db');
}

// V6.2 — the only unauthenticated relay endpoints added for the approval-gated
// QR bootstrap. Skipped by exact method + path only; the handlers for them are
// registered before the auth middleware and never call next().
const PUBLIC_QR_PAIRING_PATHS = new Set([
  '/api/v1/remote/pair/claim',
  '/api/v1/remote/pair/status',
  '/api/v1/remote/pair/complete',
]);

// Secure cookies are an explicit opt-in for deployments that terminate TLS in
// front of the relay. Never infer this from request headers (e.g. X-Forwarded-Proto).
export function resolveRelayCookieSecure(env = process.env) {
  return env.SHALL_RELAY_COOKIE_SECURE === '1';
}

const PAIR_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#181613"><title>Pair with Shall</title>
<style>
:root{color-scheme:light dark;--bg:#f7f3eb;--surface:#fffdf8;--text:#231f1a;--muted:#6d6257;--line:#e5dccf;--accent:#a64b2a;--accent-ink:#fff;--ok:#166534;--err:#991b1b}
@media(prefers-color-scheme:dark){:root{--bg:#171512;--surface:#211e1a;--text:#f0e9de;--muted:#b4a697;--line:#39332b;--accent:#e08a61;--accent-ink:#1a120d;--ok:#9fe6b8;--err:#ffc4c4}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--text);font:16px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;padding:24px;padding-bottom:max(24px,env(safe-area-inset-bottom))}
main{width:min(440px,100%);background:var(--surface);border:1px solid var(--line);border-radius:24px;padding:30px 26px;box-shadow:0 24px 70px rgba(50,30,10,.12)}
.pair-brand{margin-bottom:18px;display:flex;align-items:center}
h1{font-size:27px;line-height:1.15;letter-spacing:-.035em;margin:0 0 8px;font-family:Georgia,"Times New Roman",serif;font-weight:600}
p{color:var(--muted);margin:0 0 22px}.row{display:grid;gap:7px;margin:14px 0}label{font-size:13px;font-weight:600}input{width:100%;background:var(--bg);border:1px solid var(--line);border-radius:12px;padding:13px 14px;font:inherit;color:var(--text);outline:none}input:focus{border-color:var(--accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 22%,transparent)}button{width:100%;border:0;border-radius:12px;padding:14px 16px;background:var(--accent);color:var(--accent-ink);font:inherit;font-weight:650;cursor:pointer}button:disabled{opacity:.55;cursor:progress}button.secondary{margin-top:8px;background:transparent;color:var(--text);border:1px solid var(--line);font-weight:600}[hidden]{display:none!important}.note{font-size:12.5px;line-height:1.5;color:var(--muted);margin-top:18px}.err{color:var(--err);font-size:14px;min-height:21px;margin-top:10px}.status{color:var(--muted);font-size:14px;min-height:21px;margin-top:10px}.status:empty{display:none}.help{font-size:12.5px;color:var(--muted);margin-top:14px}.help summary{cursor:pointer}
</style><style>${shallLogoCss()}</style></head><body><main>
<div class="pair-brand">${renderShallLogo({ variant: 'mark', size: 'lg', height: 48 })}</div>
<h1>Pair this device with Shall</h1>
<p>Pairing lets this browser control the Shall runtime on your Mac over your private network. You approve this device on your Mac before it can connect. Your Mac stays the execution host.</p>
<form id="pair-form">
<div class="row"><label for="code">Pairing code from your Mac</label><input id="code" name="code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" placeholder="8-character code" maxlength="16" required></div>
<div class="row"><label for="name">Device name</label><input id="name" name="name" placeholder="My iPhone" maxlength="80" required></div>
<button type="submit" id="pair-button">Pair this device</button>
<button type="button" id="pair-cancel" class="secondary" hidden>Cancel</button>
<div class="status" id="pair-status" role="status" aria-live="polite"></div>
<div class="err" id="pair-error" role="alert"></div>
</form>
<details class="help"><summary>Where do I find the code?</summary><p style="margin-top:8px">On your Mac open Shall → Remote Control → Enable Remote Control, then choose <strong>New pairing code</strong>, submit it here, and approve the request on your Mac. Codes are single-use and expire after 15 minutes.</p></details>
<div class="note">Only continue if you initiated this pairing on your own Mac. This page never exposes your projects, files, credentials or local models before pairing.</div>
</main>
<script>
const form=document.getElementById('pair-form');const err=document.getElementById('pair-error');const statusEl=document.getElementById('pair-status');const btn=document.getElementById('pair-button');const cancelBtn=document.getElementById('pair-cancel');
const initialCode=new URLSearchParams(location.search).get('code');if(initialCode)document.getElementById('code').value=initialCode.toUpperCase();
let run=0;let waiting=false;
function setBusy(busy){waiting=busy;btn.disabled=busy;btn.textContent=busy?'Waiting for approval…':'Pair this device';cancelBtn.hidden=!busy;}
function showError(message){err.textContent=message;statusEl.textContent='';setBusy(false);}
setBusy(false);
cancelBtn.addEventListener('click',()=>{run+=1;err.textContent='';statusEl.textContent='';setBusy(false);});
form.addEventListener('submit',async(e)=>{
e.preventDefault();if(waiting)return;
err.textContent='';statusEl.textContent='';
const mine=++run;setBusy(true);
try{
const claimRes=await fetch('/api/v1/remote/pair/claim',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code:document.getElementById('code').value.trim(),name:document.getElementById('name').value.trim()})});
const claim=await claimRes.json().catch(()=>({}));
if(mine!==run)return;
if(!claimRes.ok||!claim.requestId||!claim.pollToken){showError(claim.error||'Pairing failed. Create a new code on your Mac.');return;}
history.replaceState(null, '', location.pathname);
const until=claim.expiresAt?new Date(claim.expiresAt):null;
statusEl.textContent='Waiting for approval on your Mac…'+(until&&!isNaN(until)?' The request expires at '+until.toLocaleTimeString()+'.':'');
for(;;){
const res=await fetch('/api/v1/remote/pair/complete',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({requestId:claim.requestId,pollToken:claim.pollToken})});
if(mine!==run)return;
if(res.status===200){location.replace('/');return;}
if(res.status===202){await new Promise(r=>setTimeout(r,2000));if(mine!==run)return;continue;}
const data=await res.json().catch(()=>({}));
if(mine!==run)return;
showError(data.error||'Pairing could not be completed. Create a new code on your Mac and try again.');return;
}
}catch(error){if(mine!==run)return;showError('Cannot reach your Mac right now. Check the private network and try again.');}
});
</script></body></html>`;

function isPublicAsset(path, method) {
  if (method !== 'GET' && method !== 'HEAD') return false;
  return ['/manifest.webmanifest', '/sw.js', '/favicon.ico', '/icon.svg', '/favicon-16.png', '/favicon-32.png', '/favicon-48.png', '/apple-touch-icon.png', '/apple-touch-icon-180.png', '/icon-192.png', '/icon-512.png', '/icon-maskable-192.png', '/icon-maskable-512.png', '/brand.json'].includes(path) || path.startsWith('/assets/brand/') || path === '/brand/shall-53B/shall-logo.js' || path === '/brand/shall-53B/manifest.json';
}

/**
 * Build the relay app. Exported for tests; server.js only listens when executed
 * directly.
 */
export function createRelayApp({ db, runtimeUrl = resolveRuntimeUrl(), fetchImpl = fetch, cookieSecure = false, now } = {}) {
  if (!db) throw new Error('createRelayApp requires the shared store handle');
  const base = new URL(runtimeUrl).origin;
  const app = new Hono();

  // Public: pairing page and minimal PWA assets. Never protected application data.
  app.get('/pair', (c) => c.html(PAIR_PAGE));

  // V6.2 — the legacy browser route traded a pairing code for a session with no
  // owner approval. It is retired rather than left as an opt-in bypass: old
  // cached PWA pages get a clear migration error and never credentials. Node
  // device-agent enrollment (`POST /api/v1/devices/enroll`, proxied below) is
  // unchanged, and a code is not consumed by this response.
  app.post('/api/v1/remote/pair', (c) => {
    c.header('cache-control', 'no-store');
    return c.json({
      error: 'Browser pairing now requires approval on your Mac. Reload this page and use the new pairing flow.',
      code: 'LEGACY_PAIRING_REMOVED',
      migrateTo: '/pair',
    }, 410);
  });

  // V6.2 — approval-gated QR bootstrap. Registered BEFORE the auth middleware
  // and the handlers never call next(). State lives in the shared `db`; the
  // relay stays a stateless proxy with no scheduler/queue/runtime of its own.
  registerQrPairingRoutes(app, { db, cookieSecure, now });

  app.use('*', async (c, next) => {
    const method = c.req.method.toUpperCase();
    const path = c.req.path;
    if (path === '/pair') return next();
    if (isPublicAsset(path, method)) return next();
    // Legacy Node device-agent enrollment remains signature-bootstrap-free; it
    // consumes a one-time code and returns a keypair/device id (no browser shell).
    if (method === 'POST' && path === '/api/v1/devices/enroll') return next();
    // Exact method + path only: other methods/variants on these paths still go
    // through remoteAuth below (and the proxy fails closed for them).
    if (method === 'POST' && PUBLIC_QR_PAIRING_PATHS.has(path)) return next();

    const cookies = parseCookieHeader(c.req.header('cookie'));
    const token = cookies[REMOTE_SESSION_COOKIE];
    if ((method === 'GET' || method === 'HEAD') && path === '/' && !token) return c.redirect('/pair', 302);
    if ((method === 'GET' || method === 'HEAD') && path === '/' && token) {
      const session = verifyRemoteSession(db, token, { touch: false });
      if (!session.ok) return c.redirect('/pair', 302);
    }
    return remoteAuth(db)(c, next);
  });

  app.use('*', async (c, next) => {
    const method = c.req.method.toUpperCase();
    const path = c.req.path;
    if (path === '/pair' || path === '/api/v1/remote/pair' || path === '/api/v1/devices/enroll' || path.startsWith('/api/v1/health')) return next();
    if (isPublicAsset(path, method)) return next();
    if (method === 'POST' && PUBLIC_QR_PAIRING_PATHS.has(path)) return next();
    const profile = c.get('permissionProfile') ?? 'viewer';
    const allowed = authorizeRemoteRequest(profile, c.req.method, path);
    if (!allowed.ok) return c.json({ error: `remote permission denied: ${allowed.required} required`, required: allowed.required, profile }, 403);
    return next();
  });

  app.all('*', async (c) => {
    const method = c.req.method;
    // Fail closed: the three public pairing paths are answered by
    // registerQrPairingRoutes above and must never reach the authenticated proxy.
    if (method.toUpperCase() === 'POST' && PUBLIC_QR_PAIRING_PATHS.has(c.req.path)) {
      return c.json({ error: 'pairing is unavailable' }, 500);
    }
    const target = `${base}${c.req.path}${new URL(c.req.url).search}`;
    const headers = new Headers();
    for (const [k, v] of c.req.raw.headers) {
      const lower = k.toLowerCase();
      if (['host', 'cookie', 'origin', 'referer', 'content-length', 'connection', 'transfer-encoding', 'accept-encoding', 'x-shall-remote-profile', 'x-shall-remote-device'].includes(lower)) continue;
      headers.set(k, v);
    }
    headers.set('origin', base); // loopback runtime origin; browser origin is authenticated by this relay
    const body = ['GET', 'HEAD'].includes(method) ? undefined : await c.req.arrayBuffer();
    let upstream;
    try {
      upstream = await fetchImpl(target, { method, headers, body, redirect: 'manual' });
    } catch {
      return c.json({ error: 'Shall host is unavailable', offline: true }, 502);
    }
    const outHeaders = new Headers();
    for (const [k, v] of upstream.headers) {
      const lower = k.toLowerCase();
      if (['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(lower)) continue;
      outHeaders.append(k, v);
    }
    outHeaders.set('x-shall-runtime', 'authoritative-proxy');
    outHeaders.set('x-shall-auth', c.get('authMethod') ?? 'unknown');
    return new Response(upstream.body, { status: upstream.status, headers: outHeaders });
  });
  return app;
}

export function startRelay({ env = process.env, db, fetchImpl = fetch } = {}) {
  const host = env.SHALL_BIND ?? '127.0.0.1';
  const port = Number(env.SHALL_RELAY_PORT ?? 3100);
  assertPrivateBind(host);
  const runtimeUrl = resolveRuntimeUrl(env);
  const store = db ?? openStore(resolveRelayDbPath(env));
  const app = createRelayApp({ db: store, runtimeUrl, fetchImpl, cookieSecure: resolveRelayCookieSecure(env) });
  const server = serve({ fetch: app.fetch, hostname: host, port }, (info) => {
    console.log(`Shall remote relay → http://${info.address}:${info.port}/ [authenticated; authoritative runtime ${runtimeUrl}]`);
  });
  return { app, server, db: store, host, port, runtimeUrl };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  startRelay();
}
