// Shall Control Center — local runtime entry point (spec §161: localhost:3000 preferred).
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { createServer } from 'node:net';

const PREFERRED_PORT = Number(process.env.PORT || 3000);

// Handle port conflicts without terminating unrelated applications (spec §161).
function portFree(port) {
  return new Promise((resolve) => {
    const srv = createServer()
      .once('error', () => resolve(false))
      .once('listening', () => srv.close(() => resolve(true)))
      .listen(port, '127.0.0.1');
  });
}

let port = PREFERRED_PORT;
for (let i = 0; i < 20 && !(await portFree(port)); i++) port++;

const { app } = createApp();
serve({ fetch: app.fetch, port }, (info) => {
  console.log(`${'Shall Control Center'} → http://localhost:${info.port}/`);
  if (info.port !== PREFERRED_PORT) console.log(`(port ${PREFERRED_PORT} was busy — using ${info.port} instead; nothing was terminated)`);
});
