#!/usr/bin/env node
// w870 / Round 249 — read-only local-model runtime inventory (Device A + Device B).
//
// LOCAL-ONLY and READ-ONLY:
//   * Device A: loopback Ollama API (GET /api/version, /api/tags, /api/ps; POST /api/show),
//     `ollama --version`, macOS host telemetry (sysctl, vm_stat, memory_pressure, pmset, top,
//     df, du), Ollama process listing via `ps` filtered to ollama/llama-server names only.
//   * Device B: the existing SSH alias `vanthor-intel-worker` with BatchMode + strict host
//     keys, running only read-only inspection commands (no server start, no downloads,
//     no writes, no Kiorly files/processes, no model load).
//   * No inference is performed here and no model is loaded or unloaded.
//   * Never reads credentials, Keychain, or other applications' data.
//
// Usage:
//   node scripts/local/local-model-inventory-r249.mjs [--out=<path>] [--skip-ssh]
//
// Raw command outputs are written next to the inventory JSON under <out-dir>/inventory-raw/
// so every number in the inventory can be traced back to what the machine actually said.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const SCHEMA = 'shall.local-model-inventory-r249.v1';
export const TASK = Object.freeze({
  id: 'P0-LOCAL-MODEL-INVENTORY-BOUNDED-QUALIFICATION',
  priority: 'P0',
  tree: 'tree-5b69afa374319480',
  worker: 'w870-local-model-qualification',
  round: 249,
});

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
export const DEFAULT_OUT_DIR = path.join(REPO_ROOT, 'reports', 'evidence', 'local-model-qualification-r249');
export const DEFAULT_BASE_URL = 'http://127.0.0.1:11434';
export const DEFAULT_SSH_ALIAS = 'vanthor-intel-worker';

// Pinned digests observed in the 2026-12-25 Device A inventory (w780) and re-verified live.
export const EXPECTED_DIGESTS = Object.freeze({
  'qwen2.5:0.5b': 'a8b0c51577010a279d933d14c2a8ab4b268079d44c5c8830c0a93900f1827c67',
  'qwen2.5-coder:7b': 'dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364',
  'gpt-oss:20b': 'f38aa0c53da5f8c49d08c43a99df24ff53167fe68e24664a7777288e7656fdfe',
  'qwen3-coder:30b': '06c1097efce0431c2045fe7b2e5108366e43bee1b4603a7aded8f21689e90bca',
});

function run(cmd, args = [], { timeoutMs = 15000, env = process.env } = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: timeoutMs, env, maxBuffer: 16 * 1024 * 1024 });
  return {
    cmd: [cmd, ...args].join(' '),
    status: r.status,
    error: r.error ? String(r.error.message).slice(0, 200) : null,
    stdout: r.stdout || '',
    stderr: r.stderr || '',
  };
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function parseVmStat(text) {
  const pageSize = Number((/page size of (\d+) bytes/.exec(text) || [])[1] || 16384);
  const field = (name) => {
    const re = new RegExp(`${name}:\\s+(\\d+)\\.`, 'm');
    const m = re.exec(text);
    return m ? Number(m[1]) : null;
  };
  const pages = {
    free: field('Pages free'),
    inactive: field('Pages inactive'),
    speculative: field('Pages speculative'),
    purgeable: field('Pages purgeable'),
    active: field('Pages active'),
    wired: field('Pages wired down'),
    compressor: field('Pages occupied by compressor'),
    fileBacked: field('File-backed pages'),
    anonymous: field('Anonymous pages'),
  };
  const availablePages = [pages.free, pages.inactive, pages.speculative, pages.purgeable];
  const availableBytes = availablePages.every((x) => x !== null) ? availablePages.reduce((a, b) => a + b, 0) * pageSize : null;
  return {
    pageSize,
    pages,
    bytes: {
      free: pages.free === null ? null : pages.free * pageSize,
      inactive: pages.inactive === null ? null : pages.inactive * pageSize,
      speculative: pages.speculative === null ? null : pages.speculative * pageSize,
      purgeable: pages.purgeable === null ? null : pages.purgeable * pageSize,
      wired: pages.wired === null ? null : pages.wired * pageSize,
      compressor: pages.compressor === null ? null : pages.compressor * pageSize,
      fileBacked: pages.fileBacked === null ? null : pages.fileBacked * pageSize,
      anonymous: pages.anonymous === null ? null : pages.anonymous * pageSize,
    },
    availableMemoryBytes: availableBytes,
    availableMemoryGiB: availableBytes === null ? null : round(availableBytes / 1024 ** 3, 2),
    compressorGiB: pages.compressor === null ? null : round((pages.compressor * pageSize) / 1024 ** 3, 2),
  };
}

function parseSwapUsage(text) {
  const t = /total\s*=\s*([\d.]+)M/.exec(String(text || ''));
  const u = /used\s*=\s*([\d.]+)M/.exec(String(text || ''));
  const totalBytes = t ? Math.round(Number(t[1]) * 1024 * 1024) : null;
  const usedBytes = u ? Math.round(Number(u[1]) * 1024 * 1024) : null;
  return {
    totalBytes,
    usedBytes,
    usedFraction: totalBytes ? round(usedBytes / totalBytes, 4) : null,
  };
}

function round(v, d = 2) {
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

function parseMemoryPressureFreePct(text) {
  const m = /System-wide memory free percentage:\s*(\d+)%/.exec(String(text || ''));
  return m ? Number(m[1]) : null;
}

function parseTop(text) {
  const out = {};
  const load = /Load Avg:\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)/.exec(text);
  if (load) out.loadAverage = [Number(load[1]), Number(load[2]), Number(load[3])];
  const cpu = /CPU usage:\s*([\d.]+)% user,\s*([\d.]+)% sys,\s*([\d.]+)% idle/.exec(text);
  if (cpu) out.cpuUsagePercent = { user: Number(cpu[1]), sys: Number(cpu[2]), idle: Number(cpu[3]) };
  const phys = /PhysMem:\s*(.*)/.exec(text);
  if (phys) out.physMem = phys[1].trim();
  const procs = /Processes:\s*(.*)/.exec(text);
  if (procs) out.processes = procs[1].trim();
  return out;
}

function parseTherm(text) {
  return {
    thermalWarningRecorded: !/No thermal warning level has been recorded/i.test(text),
    performanceWarningRecorded: !/No performance warning level has been recorded/i.test(text),
    cpuPowerStatusRecorded: !/No CPU power status has been recorded/i.test(text),
    raw: String(text || '').trim().split('\n').slice(0, 8),
  };
}

function parseBattery(text) {
  return {
    powerSource: /AC Power/.test(text) ? 'AC Power' : /Battery Power/.test(text) ? 'Battery Power' : 'unknown',
    raw: String(text || '').trim().split('\n').slice(0, 4),
  };
}

// ---------------------------------------------------------------------------
// Device A
// ---------------------------------------------------------------------------

async function fetchJson(url, options = {}) {
  const { timeoutMs = 8000, ...rest } = options;
  const res = await fetch(url, { ...rest, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* keep null */ }
  return { ok: res.ok, status: res.status, body, text };
}

function ollamaProcessesA() {
  const out = run('ps', ['-axo', 'pid=,ppid=,rss=,%cpu=,comm=']).stdout;
  const procs = [];
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.,]+)\s+(.*)$/.exec(line);
    if (!m) continue;
    if (!/ollama|llama-server|llama-cli|llama_runner/i.test(m[5])) continue;
    procs.push({ pid: Number(m[1]), ppid: Number(m[2]), rssBytes: Number(m[3]) * 1024, cpuPercent: Number(m[4].replace(',', '.')), comm: m[5] });
  }
  return procs;
}

function ollamaEnvA() {
  const pids = ollamaProcessesA().map((p) => p.pid);
  let raw = '';
  for (const pid of pids) {
    const r = run('ps', ['eww', '-p', String(pid)]);
    raw += r.stdout + '\n';
  }
  const kept = {};
  for (const token of raw.split(/\s+/)) {
    const m = /^(OLLAMA_(?:MODELS|NO_CLOUD|HOST|KEEP_ALIVE|MAX_LOADED_MODELS|FLASH_ATTENTION|CONTEXT_LENGTH))=(.*)$/.exec(token);
    if (m) kept[m[1]] = m[2];
  }
  return kept;
}

async function inventoryDeviceA({ rawDir, baseUrl }) {
  const raw = {};
  const save = (name, content) => {
    raw[name] = content;
    writeFileSync(path.join(rawDir, name), typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  };

  const version = run('ollama', ['--version']);
  save('a-ollama-cli-version.txt', version.stdout + version.stderr);
  const appVersion = run('/Applications/Ollama.app/Contents/Resources/ollama', ['--version']);
  save('a-ollama-app-version.txt', appVersion.stdout + appVersion.stderr);

  const apiVersion = await fetchJson(`${baseUrl}/api/version`);
  save('a-ollama-api-version.json', apiVersion.text);
  const tags = await fetchJson(`${baseUrl}/api/tags`);
  save('a-ollama-tags.json', tags.text);
  const ps = await fetchJson(`${baseUrl}/api/ps`);
  save('a-ollama-ps-before.json', ps.text);

  const tagModels = Array.isArray(tags.body?.models) ? tags.body.models : [];
  const models = [];
  for (const m of tagModels) {
    const show = await fetchJson(`${baseUrl}/api/show`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: m.name }),
      timeoutMs: 20000,
    });
    const key = m.name.replace(/[:/]/g, '_');
    save(`a-show-${key}.json`, show.text);
    const s = show.body || {};
    const info = s.model_info || {};
    const ctxKey = Object.keys(info).find((k) => k.endsWith('.context_length'));
    models.push({
      name: m.name,
      model: m.model,
      digest: m.digest,
      sizeBytes: m.size,
      sizeGiB: round(m.size / 1024 ** 3, 3),
      modifiedAt: m.modified_at,
      family: m.details?.family ?? null,
      families: m.details?.families ?? [],
      parameterSize: m.details?.parameter_size ?? null,
      quantization: m.details?.quantization_level ?? null,
      contextLengthMetadata: m.details?.context_length ?? null,
      embeddingLength: m.details?.embedding_length ?? null,
      runner: m.details?.runner ?? null,
      capabilitiesFromTags: m.capabilities ?? [],
      expectedDigest: EXPECTED_DIGESTS[m.name] ?? null,
      digestMatchesExpected: EXPECTED_DIGESTS[m.name] ? m.digest === EXPECTED_DIGESTS[m.name] : null,
      show: {
        capabilities: s.capabilities ?? [],
        architecture: info['general.architecture'] ?? null,
        parameterCount: info['general.parameter_count'] ?? null,
        contextLength: ctxKey ? info[ctxKey] : null,
        embeddingLength: info[Object.keys(info).find((k) => k.endsWith('.embedding_length'))] ?? null,
        blockCount: info[Object.keys(info).find((k) => k.endsWith('.block_count'))] ?? null,
        expertCount: info[Object.keys(info).find((k) => k.endsWith('.expert_count'))] ?? null,
        expertUsedCount: info[Object.keys(info).find((k) => k.endsWith('.expert_used_count'))] ?? null,
        languages: info['general.languages'] ?? null,
        license: info['general.license'] ?? null,
        licenseTextSha256: sha256(String(s.license || '')),
        templateSha256: sha256(String(s.template || '')),
        thinking: s.thinking ?? null,
        requires: s.requires ?? null,
        modifiedAt: s.modified_at ?? null,
      },
    });
  }
  models.sort((a, b) => a.sizeBytes - b.sizeBytes);

  const sysctl = run('sysctl', ['-n', 'hw.memsize', 'hw.ncpu', 'hw.pagesize', 'machdep.cpu.brand_string', 'hw.perflevel0.logicalcpu', 'hw.perflevel1.logicalcpu', 'kern.hv_vmm_present']);
  save('a-sysctl.txt', sysctl.stdout + sysctl.stderr);
  const swVers = run('sw_vers');
  save('a-sw_vers.txt', swVers.stdout);
  const uname = run('uname', ['-mrs']);
  save('a-uname.txt', uname.stdout);
  const uptime = run('uptime');
  save('a-uptime.txt', uptime.stdout);
  const loadavg = run('sysctl', ['-n', 'vm.loadavg']);
  save('a-loadavg.txt', loadavg.stdout);
  const vmStat = run('vm_stat');
  save('a-vm_stat.txt', vmStat.stdout);
  const memPressure = run('memory_pressure', ['-Q']);
  save('a-memory_pressure.txt', (memPressure.stdout + memPressure.stderr).trim());
  const swap = run('sysctl', ['-n', 'vm.swapusage']);
  save('a-swapusage.txt', swap.stdout);
  const therm = run('pmset', ['-g', 'therm']);
  save('a-pmset-therm.txt', (therm.stdout + therm.stderr).trim());
  const batt = run('pmset', ['-g', 'batt']);
  save('a-pmset-batt.txt', (batt.stdout + batt.stderr).trim());
  const top = run('top', ['-l', '1', '-n', '0'], { timeoutMs: 10000 });
  save('a-top.txt', top.stdout);
  const df = run('df', ['-kP', '/System/Volumes/Data']);
  save('a-df.txt', df.stdout + df.stderr);
  const du = run('du', ['-sk', `${os.homedir()}/.ollama`, `${os.homedir()}/.ollama/models`], { timeoutMs: 30000 });
  save('a-du-ollama.txt', du.stdout + du.stderr);
  const procs = ollamaProcessesA();
  save('a-ollama-processes.json', JSON.stringify(procs, null, 2));
  const env = ollamaEnvA();
  save('a-ollama-env.json', JSON.stringify(env, null, 2));

  const vm = parseVmStat(vmStat.stdout);
  const loadLine = run('sysctl', ['-n', 'vm.loadavg']).stdout;
  const loadNums = (/\{?\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\}?/.exec(loadLine) || []).slice(1).map(Number);
  const cpuCount = os.cpus().length;
  const perLevel = /(\d+)\s+(\d+)\s*$/.exec(sysctl.stdout.split('\n').slice(4, 6).join(' '));
  const topParsed = parseTop(top.stdout);
  const thermParsed = parseTherm(therm.stdout);
  const disk = (() => {
    const lines = df.stdout.trim().split('\n');
    const cols = lines[lines.length - 1].trim().split(/\s+/);
    return { filesystem: cols[0], totalKiB: Number(cols[1]), availableKiB: Number(cols[3]), capacity: cols[4], mount: cols[5] };
  })();
  const duOllama = {};
  for (const line of du.stdout.trim().split('\n')) {
    const m = /^(\d+)\s+(.*)$/.exec(line.trim());
    if (m) duOllama[m[2]] = Number(m[1]) * 1024;
  }

  return {
    device: 'A',
    role: 'MacBook Pro (Apple M5 Pro), arm64 — primary local inference host',
    collectedAt: new Date().toISOString(),
    host: os.hostname(),
    platform: `${os.platform()} ${os.release()}`,
    productVersion: swVers.stdout.trim().split('\n').join(' | '),
    arch: os.arch(),
    cpuModel: os.cpus()[0]?.model ?? null,
    logicalCpus: cpuCount,
    performanceCores: perLevel ? Number(perLevel[1]) : null,
    efficiencyCores: perLevel ? Number(perLevel[2]) : null,
    totalMemoryBytes: os.totalmem(),
    totalMemoryGiB: round(os.totalmem() / 1024 ** 3, 2),
    loadAverage: loadNums.some(Number.isNaN) ? null : loadNums,
    loadPerCore: loadNums.length === 3 ? round(loadNums[0] / cpuCount, 3) : null,
    uptime: uptime.stdout.trim(),
    snapshot: {
      availableMemoryGiB: vm.availableMemoryGiB,
      availableMemoryBytes: vm.availableMemoryBytes,
      compressorGiB: vm.compressorGiB,
      wiredGiB: vm.bytes.wired === null ? null : round(vm.bytes.wired / 1024 ** 3, 2),
      fileBackedGiB: vm.bytes.fileBacked === null ? null : round(vm.bytes.fileBacked / 1024 ** 3, 2),
      anonymousGiB: vm.bytes.anonymous === null ? null : round(vm.bytes.anonymous / 1024 ** 3, 2),
      freeBytes: vm.bytes.free,
      inactiveBytes: vm.bytes.inactive,
      speculativeBytes: vm.bytes.speculative,
      purgeableBytes: vm.bytes.purgeable,
      memoryPressureFreePercent: parseMemoryPressureFreePct(memPressure.stdout + memPressure.stderr),
      swap: parseSwapUsage(swap.stdout),
      thermal: thermParsed,
      battery: parseBattery(batt.stdout),
      top: topParsed,
      disk,
    },
    ollama: {
      cliPath: path.join(os.homedir(), 'homebrew', 'bin', 'ollama'),
      appPath: '/Applications/Ollama.app',
      cliVersion: (version.stdout + version.stderr).trim(),
      appVersion: (appVersion.stdout + appVersion.stderr).trim(),
      apiVersion: apiVersion.body?.version ?? null,
      reachable: apiVersion.ok && tags.ok && ps.ok,
      baseUrl,
      modelsLoadedAtSnapshot: Array.isArray(ps.body?.models) ? ps.body.models.map((x) => x.name) : [],
      processes: procs,
      envNonSecret: env,
      storeBytes: duOllama,
    },
    models,
  };
}

// ---------------------------------------------------------------------------
// Device B (existing SSH alias, read-only)
// ---------------------------------------------------------------------------

export function deviceBRemoteCommand() {
  return [
    'echo "== hostname =="; hostname',
    'echo "== uname =="; uname -mrs',
    'echo "== sw_vers =="; sw_vers',
    'echo "== cpu =="; sysctl -n hw.memsize hw.ncpu machdep.cpu.brand_string',
    'echo "== load =="; sysctl -n vm.loadavg',
    'echo "== uptime =="; uptime',
    'echo "== swap =="; sysctl -n vm.swapusage',
    'echo "== pressure =="; memory_pressure -Q 2>&1 | tail -2',
    'echo "== vm_stat =="; vm_stat',
    'echo "== therm =="; pmset -g therm 2>&1 | head -6',
    'echo "== model manifest =="; cat ~/vanthor/ai/ollama-models/manifests/registry.ollama.ai/library/qwen2.5/0.5b; echo',
    'echo "== model blobs sha256 =="; cd ~/vanthor/ai/ollama-models/blobs && shasum -a 256 *',
    'echo "== model tree =="; find ~/vanthor/ai/ollama-models -type f | sort',
    'echo "== metadata head =="; cat ~/vanthor/ai/ollama-models/metadata/*.json; echo',
    'echo "== sizes =="; du -sk ~/vanthor/ai/ollama-models ~/vanthor/ai/ollama ~/vanthor/ai/ollama-home 2>/dev/null',
    'echo "== default ollama store =="; ls -la ~/.ollama 2>&1 | head -5',
    'echo "== ollama procs =="; ps -axo pid,ppid,etime,rss,%cpu,comm | grep -i -E "ollama|llama-server" | grep -v grep',
    'echo "== listeners 11434/11500 =="; lsof -nP -iTCP:11434 -sTCP:LISTEN 2>/dev/null; lsof -nP -iTCP:11500 -sTCP:LISTEN 2>/dev/null',
    'echo "== binaries =="; ls -la ~/vanthor/ai/ollama/ollama ~/vanthor/ai/ollama/llama-server 2>/dev/null',
    'echo "== end =="',
  ].join('; ');
}

export function parseDeviceBRaw(text) {
  const sections = {};
  let current = null;
  for (const line of String(text || '').split('\n')) {
    const m = /^== (.+) ==\s*$/.exec(line.trim());
    if (m) { current = m[1]; sections[current] = []; continue; }
    if (current) sections[current].push(line);
  }
  const get = (name) => (sections[name] || []).join('\n').trim();
  const lines = (name) => (sections[name] || []).map((l) => l.trim()).filter(Boolean);
  // `sysctl -n a b c` prints one value per line on macOS.
  const cpuLines = get('cpu').split('\n').map((l) => l.trim()).filter(Boolean);
  const memBytes = Number(cpuLines[0]);
  const cpuCount = Number(cpuLines[1]);
  const cpuModel = cpuLines.slice(2).join(' ');
  const loadMatch = (/\{?\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\}?/.exec(get('load')) || []).slice(1).map(Number);
  const vm = parseVmStat(get('vm_stat'));
  const manifestText = lines('model manifest').join('\n');
  let manifest = null;
  try { manifest = JSON.parse(manifestText); } catch { /* keep null */ }
  const blobHashes = {};
  for (const l of lines('model blobs sha256')) {
    const mm = /^([0-9a-f]{64})\s+sha256-([0-9a-f]{64})$/.exec(l);
    if (mm) blobHashes[mm[2]] = { actualSha256: mm[1], matches: mm[1] === mm[2] };
  }
  const layers = Array.isArray(manifest?.layers) ? manifest.layers : [];
  const modelLayer = layers.find((l) => l.mediaType === 'application/vnd.ollama.image.model') || null;
  const blobsVerified = layers.every((l) => {
    const digest = String(l.digest || '').replace(/^sha256:/, '');
    return blobHashes[digest]?.matches === true;
  });
  const sizes = {};
  for (const l of lines('sizes')) {
    const m = /^(\d+)\s+(.*)$/.exec(l);
    if (m) sizes[m[2]] = { kib: Number(m[1]), bytes: Number(m[1]) * 1024 };
  }
  const procs = lines('ollama procs');
  const listeners = lines('listeners 11434/11500');
  const defaultStore = get('default ollama store');
  const modelTree = lines('model tree');
  const models = manifest && modelLayer ? [{
    name: 'qwen2.5:0.5b',
    repository: 'registry.ollama.ai/library/qwen2.5',
    tag: '0.5b',
    manifestDigest: EXPECTED_DIGESTS['qwen2.5:0.5b'],
    manifestDigestStoredInBlobsSha256: blobHashes['a8b0c51577010a279d933d14c2a8ab4b268079d44c5c8830c0a93900f1827c67']?.actualSha256 ?? null,
    manifestDigestMatchesExpected: blobHashes['a8b0c51577010a279d933d14c2a8ab4b268079d44c5c8830c0a93900f1827c67']?.matches === true,
    modelLayerDigest: modelLayer.digest,
    modelLayerSizeBytes: modelLayer.size,
    diskSizeBytes: sizes[path.join(os.homedir(), 'vanthor', 'ai', 'ollama-models')]?.bytes ?? null,
    layerCount: layers.length,
    layers: layers.map((l) => ({ mediaType: l.mediaType, digest: l.digest, size: l.size })),
    blobHashes,
    allLayersVerifiedBySha256: blobsVerified,
    metadataHeadText: get('metadata head'),
    metadataHeadParsed: (() => { try { return JSON.parse(get('metadata head')); } catch { return null; } })(),
  }] : [];

  return {
    device: 'B',
    role: 'Intel worker (vanthor-intel-worker) — secondary local inference host',
    collectedAt: new Date().toISOString(),
    host: get('hostname'),
    arch: /x86_64/.test(get('uname')) ? 'x64' : 'unknown',
    uname: get('uname'),
    os: get('sw_vers').split('\n').join(' | '),
    cpuModel,
    logicalCpus: cpuCount,
    totalMemoryBytes: memBytes,
    totalMemoryGiB: round(memBytes / 1024 ** 3, 2),
    loadAverage: loadMatch.some(Number.isNaN) ? null : loadMatch,
    loadPerCore: loadMatch.length === 3 ? round(loadMatch[0] / cpuCount, 3) : null,
    uptime: get('uptime'),
    snapshot: {
      availableMemoryGiB: vm.availableMemoryGiB,
      availableMemoryBytes: vm.availableMemoryBytes,
      compressorGiB: vm.compressorGiB,
      freeBytes: vm.bytes.free,
      inactiveBytes: vm.bytes.inactive,
      speculativeBytes: vm.bytes.speculative,
      purgeableBytes: vm.bytes.purgeable,
      memoryPressureFreePercent: parseMemoryPressureFreePct(get('pressure')),
      swap: parseSwapUsage(get('swap')),
      thermal: parseTherm(get('therm')),
    },
    ollama: {
      runtimeDir: `${path.join(os.homedir(), 'vanthor', 'ai', 'ollama')} (copied from Device A Ollama.app on 2026-12-26 by w818)`,
      modelsDir: path.join(os.homedir(), 'vanthor', 'ai', 'ollama-models'),
      serverRunning: procs.length > 0 || listeners.length > 0,
      serverNote: 'No Ollama/llama-server process and no listener on 11434/11500 was observed at inventory time; this inventory did NOT start, stop, or load anything on B.',
      processes: procs,
      listeners,
      defaultHomeStore: defaultStore,
      defaultHomeStoreExists: !/No such file or directory/.test(defaultStore) && defaultStore.length > 0,
      dirSizes: sizes,
      modelTree,
      binaries: get('binaries'),
    },
    models,
    manifestParsed: Boolean(manifest),
  };
}

function inventoryDeviceB({ rawDir, sshAlias }) {
  const r = run('ssh', ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=12', sshAlias, deviceBRemoteCommand()], { timeoutMs: 60000 });
  const rawText = `# exit=${r.status} error=${r.error || 'none'}\n# cmd: ssh -o BatchMode=yes -o StrictHostKeyChecking=yes ${sshAlias} <read-only inventory command>\n${r.stdout}${r.stderr ? `\n# stderr:\n${r.stderr}` : ''}`;
  writeFileSync(path.join(rawDir, 'b-ssh-inventory-raw.txt'), rawText);
  if (r.status !== 0 || !r.stdout.includes('== end ==')) {
    return {
      device: 'B',
      collectedAt: new Date().toISOString(),
      sshAlias,
      reachable: false,
      error: r.error || `ssh exit ${r.status}`,
      rawExit: r.status,
    };
  }
  return { ...parseDeviceBRaw(r.stdout), sshAlias, reachable: true };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

export function parseArgs(argv) {
  const args = { outDir: DEFAULT_OUT_DIR, skipSsh: false, help: false };
  for (const raw of argv) {
    if (raw === '--help' || raw === '-h') { args.help = true; continue; }
    if (raw === '--skip-ssh') { args.skipSsh = true; continue; }
    const m = /^--([a-z0-9-]+)=(.*)$/s.exec(raw);
    if (!m) throw new Error(`unknown argument: ${raw}`);
    if (m[1] === 'out') args.outDir = path.resolve(m[2]);
    else if (m[1] === 'out-dir') args.outDir = path.resolve(m[2]);
    else if (m[1] === 'base-url') args.baseUrl = m[2];
    else throw new Error(`unknown option: --${m[1]}`);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('Usage: node scripts/local/local-model-inventory-r249.mjs [--out-dir=<dir>] [--skip-ssh]');
    return 0;
  }
  const outDir = args.outDir;
  const rawDir = path.join(outDir, 'inventory-raw');
  mkdirSync(rawDir, { recursive: true });
  const baseUrl = args.baseUrl || DEFAULT_BASE_URL;

  const a = await inventoryDeviceA({ rawDir, baseUrl });
  const b = args.skipSsh
    ? { device: 'B', reachable: null, skipped: true, collectedAt: new Date().toISOString() }
    : inventoryDeviceB({ rawDir, sshAlias: DEFAULT_SSH_ALIAS });

  const inventory = {
    schema: SCHEMA,
    task: TASK,
    generatedAt: new Date().toISOString(),
    scope: 'Read-only inventory only; no inference, no model load/unload, no downloads, no runtime changes.',
    devices: { A: a, B: b },
    summary: {
      deviceAModels: a.models.map((m) => ({ name: m.name, sizeGiB: m.sizeGiB, parameters: m.parameterSize, quantization: m.quantization, digestMatchesExpected: m.digestMatchesExpected, capabilities: m.capabilitiesFromTags })),
      deviceAInstalledModelCount: a.models.length,
      deviceAInstalledTotalBytes: a.models.reduce((s, m) => s + m.sizeBytes, 0),
      deviceAModelsLoadedAtSnapshot: a.ollama.modelsLoadedAtSnapshot,
      deviceBModels: (b.models || []).map((m) => ({ name: m.name, modelLayerSizeBytes: m.modelLayerSizeBytes, digestMatchesExpected: m.manifestDigestMatchesExpected, layersVerified: m.allLayersVerifiedBySha256 })),
      deviceBServerRunning: b.ollama ? b.ollama.serverRunning : null,
    },
  };
  const outPath = path.join(outDir, 'inventory.json');
  writeFileSync(outPath, JSON.stringify(inventory, null, 2) + '\n');
  console.log(JSON.stringify({ outPath, summary: inventory.summary }, null, 2));
  return 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().then((code) => { process.exitCode = code; }).catch((err) => { console.error(err); process.exitCode = 1; });
}
