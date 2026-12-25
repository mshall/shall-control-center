#!/usr/bin/env node
//
// P0 DEVICE-CONNECTIVITY-LIFECYCLE — bounded, read-only SSH connectivity monitor.
//
// Scope / safety:
//   * read-only: the only remote commands are fixed inventory/section probes
//     (hostname, uname, sysctl, sw_vers, pmset, ioreg, networksetup, ipconfig,
//     ifconfig, last). Nothing is written, configured, woken or restarted.
//   * strict host-key checking (StrictHostKeyChecking=yes, UpdateHostKeys=no);
//     auth / host-key / identity / parse failures fail closed and stop probing.
//   * bounded: at most --probes probes, a hard per-probe timeout, exponential
//     backoff with circuit cooldown, a maximum elapsed budget and probe cap.
//   * durable: every probe is appended to a JSON journal and checkpointed
//     atomically; --resume continues from the persisted cursor.
//   * privacy: no usernames, key paths or raw stderr are stored; diagnostics go
//     through sanitizeDiagnostic and the journal rejects secret-shaped fields.
//
// Exit codes: 0 = final state online, 1 = not online, 2 = usage/argument error,
//             3 = fail-closed journal or probe error.
//
// Usage:
//   node scripts/local/device-connectivity-monitor.mjs probe \
//     --alias vanthor-intel-worker --journal <evidence.json> \
//     --expected-hostname Mohameds-MBP --expected-arch x86_64 \
//     --expected-model MacBookPro16,1 --probes 3 --interval-ms 8000
//   node scripts/local/device-connectivity-monitor.mjs show --journal <evidence.json>
//   node scripts/local/device-connectivity-monitor.mjs classify --input <input.json>

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  DEVICE_INVENTORY_HEADER,
  DeviceConnectivityError,
  normalizePolicy,
  classifySshFailure,
  evaluateIdentity,
  parseInventory,
  inventorySection,
  normalizeInventory,
  createConnectivityState,
  applyProbeOutcome,
  planNextProbe,
  classifyLifecycleEvidence,
  sanitizeDiagnostic,
  createJournal,
  appendProbeRecord,
  checkpointJournal,
  resumeJournal,
  summarizeJournal,
} from '../../packages/shall-product/src/deviceConnectivity.js';

const SCRIPT_NAME = 'device-connectivity-monitor';
const ALIAS_RE = /^[A-Za-z0-9][A-Za-z0-9_.@-]*$/;
const IFACE_RE = /^[a-z][a-z0-9]{0,15}$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const DEFAULT_INPUT_MAX_BYTES = 1024 * 1024;

function usage() {
  return [
    'Usage:',
    '  node scripts/local/device-connectivity-monitor.mjs probe [options]',
    '  node scripts/local/device-connectivity-monitor.mjs show --journal <file>',
    '  node scripts/local/device-connectivity-monitor.mjs classify --input <file> [--out <file>]',
    '',
    'probe options:',
    '  --alias <ssh-alias>            existing ssh config alias (must not start with "-")',
    '  --journal <path>               durable evidence journal JSON (required)',
    '  --identity-file <path>         JSON {hostname, architecture, [modelIdentifier]}',
    '  --expected-hostname <name>     registered hostname (identity check)',
    '  --expected-arch <arch>         registered architecture (identity check)',
    '  --expected-model <id>          optional registered model identifier',
    '  --probes <n>                   probes to add in this invocation (default 3, max policy.maxProbes)',
    '  --interval-ms <ms>             spacing after a healthy probe (default 15000)',
    '  --timeout-ms <ms>              hard per-probe timeout (default 12000)',
    '  --connect-timeout-sec <sec>    ssh ConnectTimeout (default 6)',
    '  --wifi-interface <name>        Wi-Fi interface for lifecycle facts (default en0)',
    '  --incident-id <id>             incident id for a new journal (default device-connectivity-<epoch-ms>)',
    '  --window-start <iso>           incident window start (optional)',
    '  --window-end <iso>             incident window end (optional)',
    '  --resume                       continue an existing journal from its checkpoint',
    '  --no-lifecycle                 skip the post-recovery read-only lifecycle collection',
    '  --json                         print the final JSON summary to stdout (always on)',
    '  --help',
    '',
    'Read-only. No remote writes, no wake, no key creation, no config change.',
  ].join('\n');
}

function parseArgv(argv) {
  const args = [...argv];
  const opts = { command: 'probe', probes: 3, intervalMs: 15000, timeoutMs: 12000, connectTimeoutSec: 6, wifiInterface: 'en0', lifecycle: true, json: true, resume: false };
  if (args.length > 0 && !args[0].startsWith('-')) opts.command = args.shift();
  const valueFlags = {
    '--alias': 'alias',
    '--journal': 'journal',
    '--identity-file': 'identityFile',
    '--expected-hostname': 'expectedHostname',
    '--expected-arch': 'expectedArch',
    '--expected-model': 'expectedModel',
    '--probes': 'probes',
    '--interval-ms': 'intervalMs',
    '--timeout-ms': 'timeoutMs',
    '--connect-timeout-sec': 'connectTimeoutSec',
    '--wifi-interface': 'wifiInterface',
    '--incident-id': 'incidentId',
    '--window-start': 'windowStart',
    '--window-end': 'windowEnd',
    '--input': 'input',
    '--out': 'out',
  };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') { opts.help = true; continue; }
    if (arg === '--resume') { opts.resume = true; continue; }
    if (arg === '--no-lifecycle') { opts.lifecycle = false; continue; }
    if (arg === '--lifecycle') { opts.lifecycle = true; continue; }
    if (arg === '--json') { opts.json = true; continue; }
    if (Object.prototype.hasOwnProperty.call(valueFlags, arg)) {
      if (i + 1 >= args.length) throw new Error(`missing value for ${arg}`);
      const key = valueFlags[arg];
      const raw = args[i + 1];
      i += 1;
      if (['probes', 'intervalMs', 'timeoutMs', 'connectTimeoutSec'].includes(key)) {
        const num = Number(raw);
        if (!Number.isFinite(num) || num < 0) throw new Error(`--${key} must be a non-negative number`);
        opts[key] = Math.floor(num);
      } else {
        opts[key] = raw;
      }
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  return opts;
}

function requireString(value, flag) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${flag} is required`);
  return value.trim();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function sshConfigFor(alias) {
  const res = spawnSync('ssh', ['-G', alias], { encoding: 'utf8', timeout: 5000, maxBuffer: 1024 * 1024 });
  if (res.error || res.status !== 0) return { hostname: null, port: null };
  const kv = {};
  for (const line of (res.stdout || '').split('\n')) {
    const space = line.indexOf(' ');
    if (space > 0) {
      const key = line.slice(0, space);
      if (!(key in kv)) kv[key] = line.slice(space + 1).trim();
    }
  }
  return { hostname: kv.hostname || null, port: /^\d+$/.test(kv.port || '') ? Number(kv.port) : null };
}

function mdnsLookup(hostname) {
  const name = hostname.endsWith('.local') ? hostname : `${hostname}.local`;
  const out = { name, ips: [], resolved: false };
  try {
    const res = spawnSync('/usr/bin/dscacheutil', ['-q', 'host', '-a', 'name', name], { encoding: 'utf8', timeout: 4000, maxBuffer: 256 * 1024 });
    if (res.error || res.status !== 0) return out;
    const ips = [...(res.stdout || '').matchAll(/ip_address:\s*(\S+)/g)].map((m) => m[1]).filter((ip) => IPV4_RE.test(ip));
    out.ips = [...new Set(ips)];
    out.resolved = out.ips.length > 0;
  } catch {
    // Local mDNS resolution is best-effort evidence only.
  }
  return out;
}

function sshOptions(connectTimeoutSec) {
  return [
    '-o', 'BatchMode=yes',
    '-o', `ConnectTimeout=${connectTimeoutSec}`,
    '-o', 'StrictHostKeyChecking=yes',
    '-o', 'UpdateHostKeys=no',
    '-o', 'ForwardAgent=no',
    '-o', 'ForwardX11=no',
    '-o', 'ClearAllForwardings=yes',
    '-o', 'ControlMaster=no',
    '-o', 'ControlPath=none',
    '-o', 'NumberOfPasswordPrompts=0',
    '-o', 'ConnectionAttempts=1',
    '-o', 'ServerAliveInterval=3',
    '-o', 'ServerAliveCountMax=1',
    '-o', 'LogLevel=ERROR',
  ];
}

const sectionCmd = (name, command) => `printf '#section ${name}\\n'; ${command}`;

const PROBE_SCRIPT = [
  `printf '${DEVICE_INVENTORY_HEADER}\\n'`,
  sectionCmd('hostname', '/bin/hostname 2>/dev/null'),
  sectionCmd('arch', '/usr/bin/uname -m 2>/dev/null'),
  sectionCmd('model', '/usr/sbin/sysctl -n hw.model 2>/dev/null'),
  sectionCmd('os_version', '/usr/bin/sw_vers -productVersion 2>/dev/null'),
  sectionCmd('os_build', '/usr/bin/sw_vers -buildVersion 2>/dev/null'),
  sectionCmd('boottime', '/usr/sbin/sysctl -n kern.boottime 2>/dev/null'),
].join('\n');

function lifecycleScript(wifiIface) {
  return [
    `IFACE=${wifiIface}`,
    `printf '${DEVICE_INVENTORY_HEADER}\\n'`,
    sectionCmd('hostname', '/bin/hostname 2>/dev/null'),
    sectionCmd('local_hostname', '/usr/sbin/scutil --get LocalHostName 2>/dev/null'),
    sectionCmd('arch', '/usr/bin/uname -m 2>/dev/null'),
    sectionCmd('model', '/usr/sbin/sysctl -n hw.model 2>/dev/null'),
    sectionCmd('os_version', '/usr/bin/sw_vers -productVersion 2>/dev/null'),
    sectionCmd('os_build', '/usr/bin/sw_vers -buildVersion 2>/dev/null'),
    sectionCmd('boottime', '/usr/sbin/sysctl -n kern.boottime 2>/dev/null'),
    sectionCmd('uptime', '/usr/bin/uptime 2>/dev/null'),
    sectionCmd('pmset_custom', '/usr/bin/pmset -g custom 2>/dev/null'),
    sectionCmd('pmset_batt', '/usr/bin/pmset -g batt 2>/dev/null'),
    sectionCmd('clamshell', '/usr/sbin/ioreg -r -k AppleClamshellState -d 4 2>/dev/null | /usr/bin/grep -E \'"AppleClamshellState"|"AppleClamshellCausesSleep"\' | /usr/bin/head -4'),
    sectionCmd('wifi_power', '/usr/sbin/networksetup -getairportpower "$IFACE" 2>/dev/null'),
    sectionCmd('wifi_ip', '/usr/sbin/ipconfig getifaddr "$IFACE" 2>/dev/null'),
    sectionCmd('wifi_status', '/sbin/ifconfig "$IFACE" 2>/dev/null | /usr/bin/grep -E \'status:|inet \' | /usr/bin/head -4'),
    sectionCmd('last_reboot', '/usr/bin/last reboot 2>/dev/null | /usr/bin/head -2'),
    sectionCmd('last_shutdown', '/usr/bin/last shutdown 2>/dev/null | /usr/bin/head -2'),
  ].join('\n');
}

function runSsh(alias, remoteScript, { timeoutMs, connectTimeoutSec }) {
  const startedMs = Date.now();
  const res = spawnSync('ssh', [...sshOptions(connectTimeoutSec), alias, remoteScript], {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: DEFAULT_INPUT_MAX_BYTES,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const endedMs = Date.now();
  return {
    status: Number.isInteger(res.status) ? res.status : null,
    signal: res.signal || null,
    stdout: typeof res.stdout === 'string' ? res.stdout : '',
    stderr: typeof res.stderr === 'string' ? res.stderr : '',
    errorCode: res.error && typeof res.error.code === 'string' ? res.error.code : null,
    timedOut: Boolean(res.error && res.error.code === 'ETIMEDOUT'),
    durationMs: endedMs - startedMs,
    atMs: endedMs,
  };
}

function diagnosticFromFailure(classification, extra) {
  if (extra) return extra;
  return classification.summary || null;
}

function executeProbe({ alias, registered, timeoutMs, connectTimeoutSec }) {
  const res = runSsh(alias, PROBE_SCRIPT, { timeoutMs, connectTimeoutSec });
  const at = new Date(res.atMs).toISOString();
  const startedAt = new Date(res.atMs - res.durationMs).toISOString();
  let errorClass = 'ok';
  let success = false;
  let identityMatch = null;
  let remoteHostname = null;
  let remoteArch = null;
  let diagnostic = null;
  if (res.timedOut) {
    errorClass = 'timeout';
    diagnostic = `hard probe timeout after ${res.durationMs}ms`;
  } else {
    const cls = classifySshFailure({
      exitCode: res.status,
      signal: res.signal,
      timedOut: res.timedOut,
      stderr: res.stderr,
      stdout: res.stdout,
      errorCode: res.errorCode,
    });
    errorClass = cls.errorClass;
    if (errorClass === 'ok') {
      const parsed = parseInventory(res.stdout);
      if (!parsed.ok) {
        errorClass = 'unexpected_output';
        diagnostic = `inventory parse error: ${parsed.error}`;
      } else {
        remoteHostname = inventorySection(parsed, 'hostname') || null;
        remoteArch = inventorySection(parsed, 'arch') || null;
        const identity = evaluateIdentity(registered, {
          hostname: remoteHostname,
          architecture: remoteArch,
          modelIdentifier: inventorySection(parsed, 'model') || null,
        });
        identityMatch = identity.match;
        if (identity.match) {
          success = true;
        } else {
          errorClass = 'identity_mismatch';
          diagnostic = `identity mismatch: ${identity.mismatches.map((m) => `${m.field} expected ${m.expected} observed ${m.observed}`).join('; ') || `missing ${identity.missingObserved.join(', ')}`}`;
        }
      }
    } else {
      diagnostic = diagnosticFromFailure(cls);
    }
  }
  return { res, at, startedAt, durationMs: res.durationMs, atMs: res.atMs, success, errorClass, identityMatch, remoteHostname, remoteArch, diagnostic };
}

function loadIdentity(opts) {
  let base = {};
  if (opts.identityFile) {
    const raw = fs.readFileSync(opts.identityFile, 'utf8');
    const parsed = JSON.parse(raw);
    base = parsed && typeof parsed === 'object' && parsed.registered && typeof parsed.registered === 'object' ? parsed.registered : parsed;
    if (!base || typeof base !== 'object') throw new Error('identity file must contain a JSON object');
  }
  const identity = {
    hostname: opts.expectedHostname ?? base.hostname ?? null,
    architecture: opts.expectedArch ?? base.architecture ?? base.arch ?? null,
    modelIdentifier: opts.expectedModel ?? base.modelIdentifier ?? base.model ?? null,
    platform: base.platform ?? 'darwin',
  };
  if (typeof identity.hostname !== 'string' || !identity.hostname.trim()) throw new Error('registered hostname is required (--expected-hostname or --identity-file)');
  if (typeof identity.architecture !== 'string' || !identity.architecture.trim()) throw new Error('registered architecture is required (--expected-arch or --identity-file)');
  return identity;
}

function atomicWriteJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o644 });
  fs.renameSync(tmp, filePath);
}

function loadJournal(filePath) {
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return parsed;
}

async function runProbeCommand(opts) {
  const alias = requireString(opts.alias, '--alias');
  if (!ALIAS_RE.test(alias)) throw new Error('--alias must be a plain ssh config alias (not an option)');
  if (!opts.journal) throw new Error('--journal is required');
  const journalPath = path.resolve(opts.journal);
  if (!Number.isInteger(opts.probes) || opts.probes < 1 || opts.probes > 100) throw new Error('--probes must be an integer within 1..100');
  if (!IFACE_RE.test(opts.wifiInterface)) throw new Error('--wifi-interface must be a plain interface name');
  if (opts.connectTimeoutSec * 1000 >= opts.timeoutMs) throw new Error('--connect-timeout-sec*1000 must be below --timeout-ms');

  let journal;
  let registration;
  let policy;
  let state;
  const resuming = opts.resume;
  if (resuming) {
    if (!fs.existsSync(journalPath)) throw new Error('--resume needs an existing journal');
    journal = loadJournal(journalPath);
    const resumed = resumeJournal(journal);
    if (journal.target.alias !== alias) throw new Error(`journal alias ${journal.target.alias} does not match --alias ${alias}`);
    registration = { ...journal.target.registered };
    if (opts.expectedHostname && opts.expectedHostname !== registration.hostname) throw new Error('journal registered hostname does not match --expected-hostname');
    if (opts.expectedArch && opts.expectedArch.toLowerCase() !== String(registration.architecture).toLowerCase()) throw new Error('journal registered architecture does not match --expected-arch');
    if (opts.expectedModel && opts.expectedModel !== registration.modelIdentifier) throw new Error('journal registered model does not match --expected-model');
    if (!registration || !registration.hostname || !registration.architecture) throw new Error('journal has no complete registered identity');
    policy = normalizePolicy(journal.policy);
    state = resumed.state;
  } else {
    if (fs.existsSync(journalPath)) throw new Error(`journal already exists: ${journalPath} (use --resume or choose a new --journal path)`);
    registration = loadIdentity(opts);
    policy = normalizePolicy();
    const window = opts.windowStart || opts.windowEnd
      ? { startAt: opts.windowStart || null, endAt: opts.windowEnd || null }
      : null;
    if (window && (!window.startAt || !window.endAt || !Number.isFinite(Date.parse(window.startAt)) || !Number.isFinite(Date.parse(window.endAt)))) {
      throw new Error('both --window-start and --window-end must be valid timestamps');
    }
    const sshCfg = sshConfigFor(alias);
    const mdns = mdnsLookup(registration.hostname);
    const resolvedIp = sshCfg.hostname && IPV4_RE.test(sshCfg.hostname) ? sshCfg.hostname : (mdns.resolved ? mdns.ips[0] : null);
    const nowMs = Date.now();
    journal = createJournal({
      incidentId: opts.incidentId || `device-connectivity-${nowMs}`,
      now: nowMs,
      target: { alias, resolvedIp, port: sshCfg.port, registered: registration, mdns },
      window,
      policy,
    });
    state = journal.state;
  }

  const intervalMs = opts.intervalMs;
  let stopReason = null;
  let probesRun = 0;
  journal = checkpointJournal(journal, { savedAt: Date.now() });

  for (let i = 0; i < opts.probes; i += 1) {
    const nowMs = Date.now();
    const plan = planNextProbe(state, { now: nowMs, policy, intervalMs });
    if (plan.action === 'stop') { stopReason = plan.reason; break; }
    if (plan.delayMs > 0) await sleep(plan.delayMs);

    const seq = journal.entries.length + 1;
    const probeId = `${journal.incidentId}:${seq}`;
    process.stderr.write(`[${SCRIPT_NAME}] probe ${seq} via ${alias} ...\n`);
    const probe = executeProbe({ alias, registered: registration, timeoutMs: opts.timeoutMs, connectTimeoutSec: opts.connectTimeoutSec });
    const outcome = {
      probeId,
      at: probe.at,
      result: probe.success ? 'success' : 'failure',
      errorClass: probe.errorClass,
      durationMs: probe.durationMs,
      timedOut: probe.errorClass === 'timeout',
      identityMatch: probe.identityMatch,
    };
    const applied = applyProbeOutcome(state, outcome, { now: probe.atMs, policy, random: Math.random });
    const record = {
      seq,
      probeId,
      at: probe.at,
      startedAt: probe.startedAt,
      targetAlias: alias,
      resolvedIp: journal.target.resolvedIp,
      targetHostname: registration.hostname,
      remoteHostname: probe.remoteHostname,
      remoteArch: probe.remoteArch,
      rc: probe.res.status,
      errorClass: applied.verdict.errorClass,
      timedOut: probe.errorClass === 'timeout',
      durationMs: probe.durationMs,
      attempt: applied.attempt,
      retryAttempt: applied.retryAttempt,
      identityMatch: applied.verdict.identityMatch,
      stateBefore: state.state,
      stateAfter: applied.state.state,
      reason: applied.transition.reason,
      diagnostic: probe.diagnostic,
    };
    const appended = appendProbeRecord(journal, record, { state: applied.state });
    journal = checkpointJournal(appended.journal, { savedAt: probe.atMs });
    atomicWriteJson(journalPath, journal);
    state = applied.state;
    probesRun += 1;
    process.stderr.write(`[${SCRIPT_NAME}] seq=${seq} rc=${record.rc} class=${record.errorClass} state=${record.stateBefore}->${record.stateAfter} durationMs=${record.durationMs} attempt=${record.attempt}\n`);
    if (state.halted) { stopReason = state.haltReason; break; }
  }

  if (opts.lifecycle && state.state === 'online' && !journal.lifecycle) {
    process.stderr.write(`[${SCRIPT_NAME}] collecting read-only lifecycle inventory ...\n`);
    const lifecycleStart = Date.now();
    const res = runSsh(alias, lifecycleScript(opts.wifiInterface), { timeoutMs: Math.max(opts.timeoutMs, 15000), connectTimeoutSec: opts.connectTimeoutSec });
    const collectedAt = new Date(res.atMs).toISOString();
    let errorClass = 'ok';
    let diagnostic = null;
    let facts = null;
    let identity = null;
    let classification = null;
    if (res.timedOut) {
      errorClass = 'timeout';
    } else {
      const cls = classifySshFailure({
        exitCode: res.status, signal: res.signal, timedOut: res.timedOut, stderr: res.stderr, stdout: res.stdout, errorCode: res.errorCode,
      });
      errorClass = cls.errorClass;
      if (errorClass === 'ok') {
        const parsed = parseInventory(res.stdout);
        if (!parsed.ok) {
          errorClass = 'unexpected_output';
          diagnostic = `inventory parse error: ${parsed.error}`;
        } else {
          facts = normalizeInventory(parsed, { wifiInterface: opts.wifiInterface });
          identity = evaluateIdentity(registration, facts);
          if (!identity.match) {
            errorClass = 'identity_mismatch';
            facts = null;
            diagnostic = 'lifecycle inventory hostname/architecture/model does not match the registered identity';
          } else {
            classification = classifyLifecycleEvidence({
              facts,
              registered: registration,
              window: journal.window,
              probes: journal.entries.map((entry) => ({
                at: entry.at,
                result: entry.errorClass === 'ok' && entry.identityMatch === true ? 'success' : 'failure',
                errorClass: entry.errorClass,
              })),
              logs: null,
            });
          }
        }
      } else {
        diagnostic = diagnosticFromFailure(cls);
      }
    }
    journal = {
      ...journal,
      lifecycle: {
        collectedAt,
        durationMs: Date.now() - lifecycleStart,
        rc: res.status,
        errorClass,
        identity,
        facts,
        classification,
        diagnostic: diagnostic ? sanitizeDiagnostic(diagnostic) : null,
      },
    };
    journal = checkpointJournal(journal, { savedAt: Date.now() });
    atomicWriteJson(journalPath, journal);
    process.stderr.write(`[${SCRIPT_NAME}] lifecycle errorClass=${errorClass} classification=${classification?.classification ?? 'not_computed'}\n`);
  }

  if (!stopReason) {
    const plan = planNextProbe(state, { now: Date.now(), policy, intervalMs });
    stopReason = plan.action === 'stop' ? plan.reason : 'requested_probe_count_completed';
  }

  const summary = summarizeJournal(journal);
  const output = {
    schema: 'shall.deviceConnectivity.monitorResult.v1',
    incidentId: journal.incidentId,
    journalPath,
    resuming,
    probesAdded: probesRun,
    stopReason,
    finalState: state.state,
    halted: state.halted === true,
    haltReason: state.haltReason ?? null,
    summary,
    lifecycle: journal.lifecycle ? {
      collectedAt: journal.lifecycle.collectedAt,
      errorClass: journal.lifecycle.errorClass,
      classification: journal.lifecycle.classification?.classification ?? null,
      confidence: journal.lifecycle.classification?.confidence ?? null,
      identityMatch: journal.lifecycle.identity?.match ?? null,
    } : null,
  };
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  return state.state === 'online' ? 0 : 1;
}

function showCommand(opts) {
  if (!opts.journal) throw new Error('--journal is required');
  const journal = loadJournal(path.resolve(opts.journal));
  const resumed = resumeJournal(journal);
  const output = {
    schema: 'shall.deviceConnectivity.journalShow.v1',
    incidentId: journal.incidentId,
    target: journal.target,
    window: journal.window,
    policy: journal.policy,
    state: journal.state,
    checkpoint: journal.checkpoint,
    summary: summarizeJournal(journal),
    lifecycle: journal.lifecycle,
    resume: { ok: resumed.ok, nextSeq: resumed.nextSeq, entries: resumed.entries },
  };
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  return 0;
}

function classifyCommand(opts) {
  if (!opts.input) throw new Error('--input is required');
  const raw = fs.readFileSync(path.resolve(opts.input), 'utf8');
  const input = JSON.parse(raw);
  const result = classifyLifecycleEvidence(input);
  const text = `${JSON.stringify(result, null, 2)}\n`;
  if (opts.out) atomicWriteJson(path.resolve(opts.out), result);
  process.stdout.write(text);
  return 0;
}

async function main() {
  let opts;
  try {
    opts = parseArgv(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    return 2;
  }
  if (opts.help) { process.stdout.write(`${usage()}\n`); return 0; }
  try {
    if (opts.command === 'probe') return await runProbeCommand(opts);
    if (opts.command === 'show') return showCommand(opts);
    if (opts.command === 'classify') return classifyCommand(opts);
    process.stderr.write(`unknown command: ${opts.command}\n${usage()}\n`);
    return 2;
  } catch (err) {
    if (err instanceof DeviceConnectivityError) {
      process.stderr.write(`[${SCRIPT_NAME}] fail-closed: ${err.code}: ${err.message}\n`);
      return 3;
    }
    process.stderr.write(`[${SCRIPT_NAME}] error: ${err && err.message ? err.message : String(err)}\n`);
    return 2;
  }
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main().then((code) => { process.exitCode = code; });
}

export { loadIdentity, sshOptions, parseArgv };
