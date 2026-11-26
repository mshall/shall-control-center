// shall-remote — private remote access enforcement (spec §18 Mode B, §33).
// Two guarantees, both enforced in code:
//  1. The relay never binds to a public address — only loopback, private LAN,
//     or the Tailscale CGNAT range (100.64.0.0/10). No public laptop ports (§33).
//  2. Every API call requires a fresh Ed25519 signature from an enrolled,
//     non-revoked device (the keypair created at enrollment; the platform only
//     ever stored the public key). Replay window: 5 minutes.

import { verify, sign, createHash } from 'node:crypto';

const PRIVATE_BINDS = [
  /^127\./, /^localhost$/, /^\[?::1\]?$/,
  /^10\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, // Tailscale CGNAT 100.64.0.0/10
];

export function assertPrivateBind(host) {
  if (!host || !PRIVATE_BINDS.some((re) => re.test(host))) {
    throw new Error(`remote relay refuses to bind to '${host}' — private networks only (spec §33: no public laptop ports)`);
  }
  return true;
}

export function isTailscaleAddress(host) {
  return /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host ?? '');
}

export const SIGNATURE_WINDOW_MS = 5 * 60 * 1000;

/**
 * Verify a device signature over `${method}\n${path}\n${timestamp}\n${sha256(body)}`.
 * Returns { ok, deviceId?, reason? }.
 */
export function verifyDeviceRequest(db, { deviceId, signature, timestamp, method, path, body = '' }) {
  if (!deviceId || !signature || !timestamp) return { ok: false, reason: 'missing device credentials' };
  const ts = Date.parse(timestamp);
  if (Number.isNaN(ts) || Math.abs(Date.now() - ts) > SIGNATURE_WINDOW_MS) {
    return { ok: false, reason: 'stale or invalid timestamp (replay window 5 min)' };
  }
  const device = db.prepare('SELECT * FROM devices WHERE id = ?').get(deviceId);
  if (!device) return { ok: false, reason: 'unknown device' };
  if (device.state === 'revoked') return { ok: false, reason: 'device revoked' };
  if (!device.public_key) return { ok: false, reason: 'device has no enrolled public key' };
  const bodyHash = createHash('sha256').update(body).digest('hex');
  const payload = `${method}\n${path}\n${timestamp}\n${bodyHash}`;
  let ok = false;
  try {
    ok = verify(null, Buffer.from(payload), device.public_key, Buffer.from(signature, 'base64'));
  } catch {
    return { ok: false, reason: 'malformed signature' };
  }
  return ok ? { ok: true, deviceId } : { ok: false, reason: 'signature verification failed' };
}

/** Hono middleware enforcing device-signature auth on every request. */
export function deviceAuth(db) {
  return async (c, next) => {
    const body = c.req.method === 'GET' || c.req.method === 'HEAD' ? '' : await c.req.text();
    const result = verifyDeviceRequest(db, {
      deviceId: c.req.header('x-device-id'),
      signature: c.req.header('x-device-signature'),
      timestamp: c.req.header('x-device-timestamp'),
      method: c.req.method,
      path: c.req.path,
      body,
    });
    if (!result.ok) return c.json({ error: `device auth failed: ${result.reason}` }, 401);
    c.set('deviceId', result.deviceId);
    // Re-inject the consumed body for downstream handlers.
    c.req.raw = new Request(c.req.raw.url, { method: c.req.method, headers: c.req.raw.headers, body: body || undefined });
    await next();
  };
}

/** Sign a request payload — used by the device agent and tests. */
export function signRequest(privateKeyPem, { method, path, body = '' }) {
  const timestamp = new Date().toISOString();
  const bodyHash = createHash('sha256').update(body).digest('hex');
  const payload = `${method}\n${path}\n${timestamp}\n${bodyHash}`;
  return { timestamp, signature: sign(null, Buffer.from(payload), privateKeyPem).toString('base64') };
}
