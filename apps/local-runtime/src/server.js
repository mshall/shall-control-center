// Vanthor — local runtime entry point (spec §161). Legacy name (compatibility alias): Shall Control Center.
// Startup/shutdown log labels follow brand.appName (Vanthor, or the channel
// variant such as Vanthor Dev); they are display identity only.
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { createServer } from 'node:net';

// Accept --port <n> / --port=<n> (preview launchers forward CLI args); PORT env still wins precedence order: CLI > env > default.
const cliPort = (() => {
  const i = process.argv.findIndex((a) => a === '--port' || a.startsWith('--port='));
  if (i === -1) return null;
  const v = process.argv[i].startsWith('--port=') ? process.argv[i].slice(7) : process.argv[i + 1];
  return Number.isFinite(Number(v)) ? Number(v) : null;
})();
const PREFERRED_PORT = Number(cliPort ?? process.env.PORT ?? 3985);
// Loopback-only by default. Remote binding requires BOTH an explicit opt-in
// and a bearer token; otherwise the process refuses to start rather than
// silently exposing an unauthenticated local control plane.
const HOST = process.env.SHALL_HOST || '127.0.0.1';
const isLoopback = HOST === 'localhost' || HOST === '::1' || /^127(?:\.\d{1,3}){3}$/.test(HOST);
if (!isLoopback && (process.env.SHALL_ALLOW_REMOTE !== '1' || !process.env.SHALL_API_TOKEN)) {
  console.error('Refusing remote bind: set SHALL_ALLOW_REMOTE=1 and SHALL_API_TOKEN=<strong token>, or use SHALL_HOST=127.0.0.1.');
  process.exit(2);
}

// Handle port conflicts without terminating unrelated applications (spec §161).
function portFree(port, hostname) {
  return new Promise((resolve) => {
    const srv = createServer()
      .once('error', () => resolve(false))
      .once('listening', () => srv.close(() => resolve(true)))
      .listen(port, hostname);
  });
}

let port = PREFERRED_PORT;
for (let i = 0; i < 20 && !(await portFree(port, HOST)); i++) port++;

const { app, scheduler, db, brand } = createApp();
const server = serve({ fetch: app.fetch, port, hostname: HOST }, (info) => {
  const displayHost = HOST === '127.0.0.1' ? 'localhost' : HOST === '::1' ? '[::1]' : HOST;
  console.log(`${brand.appName} → http://${displayHost}:${info.port}/ (bound ${HOST})`);
  if (info.port !== PREFERRED_PORT) console.log(`(port ${PREFERRED_PORT} was busy — using ${info.port} instead; nothing was terminated)`);

  // Auto-start the Cezar cockpit with the shell (owner preference 2026-11-27):
  // the cockpit is the underlying engine and should always be up while working.
  // Opt out per launch with SHALL_COCKPIT_AUTOSTART=0.
  if (process.env.SHALL_COCKPIT_AUTOSTART !== '0') {
    const ensureCockpit = () => fetch(`http://localhost:${info.port}/api/v1/cockpit/start`, { method: 'POST' })
      .then((r) => r.json())
      .then((s) => console.log(`Cockpit ${s.running ? 'running' : 'starting'} → ${s.url}`))
      .catch(() => { /* cockpit stays available via the Cockpit tab Start button */ });
    ensureCockpit();
    // Watchdog: if the cockpit dies while the shell is up (crash, external kill),
    // the idempotent start endpoint brings it back. Cheap: one localhost probe/min.
    setInterval(ensureCockpit, 60_000).unref();
  }
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${brand.appName} received ${signal}; pausing active runs for recovery…`);
  try { await scheduler.stop({ timeoutMs: 5_000 }); } catch { /* best effort */ }
  server.close(() => {
    try { db.close(); } catch { /* already closed */ }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 6_000).unref();
}
process.on('SIGINT', () => { shutdown('SIGINT'); });
process.on('SIGTERM', () => { shutdown('SIGTERM'); });
