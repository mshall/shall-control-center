// Shall Control Center — local runtime entry point (spec §161). Default port 3985.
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

// Handle port conflicts without terminating unrelated applications (spec §161).
function portFree(port) {
  return new Promise((resolve) => {
    const srv = createServer()
      .once('error', () => resolve(false))
      .once('listening', () => srv.close(() => resolve(true)))
      .listen(port); // no host: matches the server's any-address bind so conflicts are detected reliably
  });
}

let port = PREFERRED_PORT;
for (let i = 0; i < 20 && !(await portFree(port)); i++) port++;

const { app } = createApp();
serve({ fetch: app.fetch, port }, (info) => {
  console.log(`${'Shall Control Center'} → http://localhost:${info.port}/`);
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
