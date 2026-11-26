// Remote relay (Mode B, spec §18/§33) — serves the Shall Control Center API on
// the private tailnet only, with enrolled-device Ed25519 signature auth on
// every /api/* request. The shell HTML stays public-free too: everything goes
// through device auth. Nothing binds publicly — enforced, not configured.
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { createApp } from '@shall/local-runtime';
import { assertPrivateBind, deviceAuth, isTailscaleAddress } from '@shall/shall-remote';

const host = process.env.SHALL_BIND ?? '127.0.0.1';
const port = Number(process.env.SHALL_RELAY_PORT ?? 3100);

assertPrivateBind(host); // refuses public binds — hard fail at startup (§33)
if (!isTailscaleAddress(host) && host !== '127.0.0.1' && host !== 'localhost') {
  console.warn(`[remote-relay] note: binding to LAN address ${host}. Prefer the tailnet address (100.x) for mobile access.`);
}

const { app: inner, db } = createApp({});
const app = new Hono();
// Enrollment is the only unauthenticated endpoint: the one-time pairing code
// (issued on the local shell, 15-min TTL) is the credential (spec §20).
app.use('*', async (c, next) => {
  if (c.req.method === 'POST' && c.req.path === '/api/v1/devices/enroll') return next();
  return deviceAuth(db)(c, next);
});
app.all('*', (c) => inner.fetch(c.req.raw)); // proxy into the runtime app after auth

serve({ fetch: app.fetch, hostname: host, port }, (info) => {
  console.log(`Shall remote relay (Mode B) → http://${info.address}:${info.port}/ [device-auth required]`);
  if (host === '127.0.0.1' || host === 'localhost') {
    console.log('[remote-relay] loopback bind — for mobile access install Tailscale and restart with SHALL_BIND=<tailnet-IP>');
  }
});
