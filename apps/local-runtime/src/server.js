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
});
