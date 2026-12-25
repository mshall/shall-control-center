#!/usr/bin/env node
// Shall Device Agent (spec §20–§23) — enrolls this machine with the local
// runtime, then reports heartbeats and telemetry. Localhost-first: talks only
// to the configured runtime URL (default http://localhost:3985).
// Enrollment requires a one-time pairing code from the shell (never stored in
// this repo; written to the device-local state dir with 0600 permissions).

import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { hostname, platform, arch, totalmem, loadavg, freemem } from 'node:os';
import { signRequest } from '../packages/shall-remote/src/index.js';

const AGENT_VERSION = '0.1.0';
const STATE_DIR = process.env.SHALL_DEVICE_HOME
  ?? join(process.env.HOME, 'Library', 'Application Support', 'shall-control-center', 'device-agent');
const STATE_FILE = join(STATE_DIR, 'agent-state.json');
const RUNTIME = (process.env.SHALL_RUNTIME_URL ?? 'http://localhost:3985').replace(/\/$/, '');

function loadState() {
  if (!existsSync(STATE_FILE)) return null;
  return JSON.parse(readFileSync(STATE_FILE, 'utf8'));
}

function saveState(state) {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
  chmodSync(STATE_FILE, 0o600); // device-local secrets stay 0600 (spec §21)
}

async function enroll(code) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const state = {
    name: hostname(),
    os: `${platform()}`,
    arch: arch(),
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
  const res = await fetch(`${RUNTIME}/api/v1/devices/enroll`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, name: state.name, os: state.os, arch: state.arch, agentVersion: AGENT_VERSION, publicKeyPem: state.publicKeyPem }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`enrollment failed: ${body.error ?? res.status}`);
  saveState({ ...state, deviceId: body.deviceId ?? body.id, enrolledAt: new Date().toISOString() });
  console.log(`enrolled: device ${body.deviceId ?? body.id} (${state.name})`);
}

async function heartbeatLoop(intervalMs = 60_000) {
  const state = loadState();
  if (!state) throw new Error('not enrolled — run: shall-device-agent enroll <CODE>');
  const beat = async () => {
    const telemetry = {
      totalMemBytes: totalmem(), freeMemBytes: freemem(), loadavg: loadavg(),
      agentVersion: AGENT_VERSION, at: new Date().toISOString(),
    };
    const payload = JSON.stringify({ state: 'online', telemetry });
    const path = `/api/v1/devices/${state.deviceId}/heartbeat`;
    const signed = signRequest(state.privateKeyPem, { method: 'POST', path, body: payload });
    try {
      const res = await fetch(`${RUNTIME}${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-device-id': state.deviceId,
          'x-device-timestamp': signed.timestamp,
          'x-device-signature': signed.signature,
        },
        body: payload,
      });
      if (!res.ok) console.error(`heartbeat rejected: HTTP ${res.status}`);
    } catch {
      console.error('runtime unreachable — will retry (offline reconciliation on next success)');
    }
  };
  await beat();
  setInterval(beat, intervalMs).unref();
  console.log(`heartbeat loop started (every ${intervalMs / 1000}s) — device ${state.deviceId}`);
  // Keep process alive for launchd; heartbeats continue via the interval.
  setInterval(() => {}, intervalMs);
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === 'enroll' && arg) {
  await enroll(arg);
} else if (cmd === 'run') {
  await heartbeatLoop();
} else if (cmd === 'status') {
  const s = loadState();
  console.log(s ? { deviceId: s.deviceId, name: s.name, os: s.os, arch: s.arch, enrolledAt: s.enrolledAt, runtime: RUNTIME } : 'not enrolled');
} else {
  console.log('usage: shall-device-agent enroll <PAIRING_CODE> | run | status');
  process.exit(2);
}
