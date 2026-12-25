#!/usr/bin/env node
// Vanthor Device Provisioning — SSH orchestrator for the pure planner in
// packages/shall-product/src/deviceProvisioning.js.
//
// Guardrails (all enforced here):
//   * SSH alias only; BatchMode, strict host-key checking, no agent forwarding.
//   * Remote writes stay under one user-owned root (default ~/vanthor), never
//     system-wide, never sudo.
//   * The Node archive is downloaded over HTTPS from the official dist URL and
//     the pinned SHA-256 is verified before extraction. A mismatch aborts and
//     leaves the previous "current" toolchain untouched.
//   * Tracked source only (`git archive <commit>`); no .git history, no secrets.
//   * A worker token is stored only in a 0600 file outside the repository and
//     is never printed, logged or put on a command line.
//
// Usage:
//   node scripts/local/vanthor-device-provision.mjs inventory --host <ssh-alias> [--json]
//   node scripts/local/vanthor-device-provision.mjs provision --host <ssh-alias> \
//     --commit <sha> --node-version v24.15.0 --node-arch x64 --node-sha256 <sha256> \
//     --test-files-file workload-files.json --evidence-dir <dir> [--dry-run]
//   node scripts/local/vanthor-device-provision.mjs register --api-url http://127.0.0.1:3996 \
//     --node-name <name> --inventory-file <inventory-after.json> --evidence-dir <dir>
//   node scripts/local/vanthor-device-provision.mjs heartbeat --api-url http://127.0.0.1:3996 \
//     --node-id <cn_id> --token-file <0600 file> --via-ssh <ssh-alias> --evidence-dir <dir>
//   node scripts/local/vanthor-device-provision.mjs rollback --host <ssh-alias> ... [--dry-run] [--apply]
//
// This script never pushes, merges, creates pull requests or touches Kiorly.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DeviceProvisioningError,
  DEVICE_PROVISIONING_WORKLOAD_SCHEMA,
  assessCompatibility,
  buildProvisioningPlan,
  compareSha256,
  createNodeRelease,
  normalizeArch,
  parseNodeTestSummary,
  planRollback,
  reconcileProvisioningPlan,
  validateProvisioningPlan,
  validateRemoteRoot,
} from '../../packages/shall-product/src/deviceProvisioning.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');
const INVENTORY_SCHEMA = 'shall.device-inventory.v1';

// Strict host verification is not overridable from the CLI. No IdentityFile is
// added here: the SSH config alias owns the key and the known_hosts entry.
const SSH_OPTIONS = [
  '-o', 'BatchMode=yes',
  '-o', 'StrictHostKeyChecking=yes',
  '-o', 'ForwardAgent=no',
  '-o', 'IdentitiesOnly=yes',
  '-o', 'PasswordAuthentication=no',
  '-o', 'KbdInteractiveAuthentication=no',
  '-o', 'ConnectTimeout=15',
  '-o', 'ServerAliveInterval=15',
  '-o', 'ServerAliveCountMax=3',
];

const BOOLEAN_FLAGS = new Set(['help', 'json', 'dry-run', 'apply', 'allow-battery', 'workspace-store-link', 'rotate-token']);
const REPEATABLE_FLAGS = new Set(['force-step']);

const HELP = `Vanthor Device Provisioning (SSH orchestrator)

Commands:
  inventory  --host <alias> [--json] [--out <file>] [--remote-root ~/vanthor]
  provision  --host <alias> --commit <sha> --node-sha256 <hex> --test-files-file <file>
             [--node-version v24.15.0] [--node-platform darwin] [--node-arch x64]
             [--remote-root ~/vanthor] [--evidence-dir <dir>] [--require-tools a,b,c]
             [--min-cores N] [--min-memory-gb N] [--min-storage-gb N] [--allow-battery]
             [--workspace-store-link] [--force-step <id>]... [--dry-run]
  register   --api-url <url> --node-name <name> --inventory-file <file>
             [--token-file <path>] [--evidence-dir <dir>] [--rotate-token]
  heartbeat  --api-url <url> --node-id <id> --token-file <path> [--via-ssh <alias>]
             [--available-storage-gb N] [--inventory-file <file>] [--evidence-dir <dir>]
  rollback   --host <alias> --commit <sha> --node-sha256 <hex> [--remote-root ~/vanthor]
             [--test-files-file <file>] [--dry-run] [--apply] [--evidence-dir <dir>]

Exit codes: 0 okay / dry-run planned; 1 failed; 2 usage error.
Tokens: stored only in a 0600 file outside the repository; never printed.
`;

// ---------------------------------------------------------------------------
// CLI + evidence helpers
// ---------------------------------------------------------------------------

class UsageError extends Error {}

function camel(key) { return key.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase()); }

function parseCli(argv) {
  const opts = { _: [], forceStep: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { opts._.push(arg); continue; }
    const eq = arg.indexOf('=');
    const raw = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
    const key = camel(raw);
    if (BOOLEAN_FLAGS.has(raw)) {
      opts[key] = eq >= 0 ? !['0', 'false', 'no'].includes(arg.slice(eq + 1).toLowerCase()) : true;
      continue;
    }
    let value;
    if (eq >= 0) value = arg.slice(eq + 1);
    else {
      value = argv[i + 1];
      if (value == null || value.startsWith('--')) throw new UsageError(`--${raw} needs a value`);
      i += 1;
    }
    if (REPEATABLE_FLAGS.has(raw)) opts[key].push(value);
    else opts[key] = value;
  }
  return opts;
}

const log = (message) => { process.stderr.write(`[vanthor-device-provision] ${message}\n`); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function need(value, flag) {
  if (value == null || value === '') throw new UsageError(`${flag} is required`);
  return value;
}

function truncate(text, max = 400) {
  const s = String(text ?? '').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function evidenceDirFor(opts) {
  const dir = opts.evidenceDir
    ? path.resolve(process.cwd(), opts.evidenceDir)
    : path.join(REPO_ROOT, 'reports', 'evidence', `device-provisioning-${new Date().toISOString().slice(0, 10)}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function writeEvidence(dir, name, value) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  const body = typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`;
  fs.writeFileSync(file, body, { mode: 0o644 });
  return file;
}

function readJsonFile(file) {
  return JSON.parse(fs.readFileSync(path.resolve(process.cwd(), file), 'utf8'));
}

function parseJsonMaybe(text) {
  try { return JSON.parse(text); } catch { return null; }
}

function sha256Text(text) { return createHash('sha256').update(text).digest('hex'); }

function replaceHomeDeep(value, home) {
  if (!home) return value;
  const json = JSON.stringify(value, (key, val) => {
    if (key === 'home') return '~';
    if (typeof val === 'string' && val.includes(home)) return val.split(home).join('~');
    return val;
  });
  return json === undefined ? undefined : JSON.parse(json);
}

function sanitizeValue(value, home) { return replaceHomeDeep(value, home); }

function expandLocalTilde(value) {
  if (typeof value !== 'string') return value;
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}

function hashFile(file) {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => h.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(h.digest('hex')));
  });
}

// ---------------------------------------------------------------------------
// Git: read-only, local, no network
// ---------------------------------------------------------------------------

function gitText(args, { allowFail = false, maxBuffer = 64 * 1024 * 1024 } = {}) {
  const res = spawnSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer });
  if (res.status !== 0 && !allowFail) throw new Error(`git ${args.join(' ')} failed: ${truncate(res.stderr, 400)}`);
  return res;
}

function resolveCommit(ref) {
  const spec = ref || 'HEAD';
  const res = gitText(['rev-parse', '--verify', `${spec}^{commit}`], { allowFail: true });
  if (res.status !== 0) throw new UsageError(`commit not found in this repository: ${spec}`);
  const sha = res.stdout.trim().toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('resolved commit is not a full SHA-1');
  return sha;
}

// ---------------------------------------------------------------------------
// SSH transport (strict host verification, no agent forwarding)
// ---------------------------------------------------------------------------

const q = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;

function sshExec(host, command, { input = null, timeoutMs = 180000, extraArgs = [] } = {}) {
  return new Promise((resolve, reject) => {
    const args = [...SSH_OPTIONS, ...extraArgs, host, command];
    const child = spawn('ssh', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const out = []; const err = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 2000).unref?.();
    }, timeoutMs);
    timer.unref?.();
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('close', (status, signal) => {
      clearTimeout(timer);
      resolve({
        status, signal, timedOut,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      });
    });
    if (input == null) child.stdin.end();
    else child.stdin.end(input);
  });
}

async function sshScript(host, script, options = {}) {
  return sshExec(host, 'sh -s', { ...options, input: `${script}${script.endsWith('\n') ? '' : '\n'}` });
}

function sshFailure(result, what) {
  return new Error(`${what} failed (ssh exit ${result.status}${result.timedOut ? ', timeout' : ''}): ${truncate(result.stderr || result.stdout, 500)}`);
}

function absRemote(p, home) {
  if (p === '~') return home;
  if (p.startsWith('~/')) return `${home}/${p.slice(2)}`;
  return p;
}

function defaultDirectories(root) {
  return [root, `${root}/toolchains`, `${root}/work`, `${root}/logs`, `${root}/evidence`, `${root}/tmp`];
}

// ---------------------------------------------------------------------------
// Inventory probe (read-only Python executed on the device via ssh stdin)
// ---------------------------------------------------------------------------

function probeScript() {
  return String.raw`
import datetime, json, os, platform, re, shutil, socket, subprocess, sys, time

REMOTE_ROOT = __REMOTE_ROOT__
PLAN_DIRECTORIES = __PLAN_DIRECTORIES__

def run(cmd, timeout=20, env=None):
    try:
        p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout, env=env)
        return p.returncode, p.stdout.decode('utf-8', 'replace').strip(), p.stderr.decode('utf-8', 'replace').strip()
    except Exception as exc:
        return None, '', str(exc)

def out(cmd, timeout=20):
    rc, so, se = run(cmd, timeout)
    return so if rc == 0 else None

def sysctl(name):
    return out(['/usr/sbin/sysctl', '-n', name])

home = os.path.expanduser('~')
root = os.path.expanduser(REMOTE_ROOT)
now = time.time()

def to_int(v):
    try:
        return int(str(v).strip())
    except Exception:
        return None

def version_of(name, pth):
    args = [pth, '--version']
    if name == 'python3':
        args = [pth, '--version']
    rc, so, se = run(args, timeout=12)
    lines = (so or se).splitlines()
    return lines[0].strip() if rc == 0 and lines else None

tool_names = ['git', 'python3', 'clang', 'swiftc', 'curl', 'tar', 'shasum', 'ssh', 'node', 'npm', 'pnpm', 'brew', 'gh', 'ollama', 'docker', 'rustc', 'cargo']
tools = {}
for name in tool_names:
    pth = shutil.which(name)
    tools[name] = {'path': pth, 'version': version_of(name, pth)} if pth else None

def discover_node_candidates():
    dirs = []
    def add_dir(d):
        if d and d not in dirs and os.path.isdir(d):
            dirs.append(d)
    for d in os.environ.get('PATH', '').split(os.pathsep):
        add_dir(d)
    login_path = None
    try:
        rcl, sol, sel = run(['/bin/zsh', '-ilc', 'printf %s "$PATH"'], timeout=20)
        if rcl == 0 and sol:
            login_path = sol.strip()
            for d in login_path.split(os.pathsep):
                add_dir(d)
    except Exception:
        login_path = None
    for d in ['/usr/local/bin', '/opt/homebrew/bin', '/opt/local/bin', os.path.join(home, '.local', 'bin')]:
        add_dir(d)
    out = []
    seen = set()
    for d in dirs:
        pth = os.path.join(d, 'node')
        if not (os.path.isfile(pth) and os.access(pth, os.X_OK)):
            continue
        rp = os.path.realpath(pth)
        if rp in seen:
            continue
        seen.add(rp)
        rc1, v1, e1 = run([pth, '-v'], timeout=10)
        if rc1 != 0:
            continue
        rc2, a2, e2 = run([pth, '-p', 'process.arch'], timeout=10)
        npm = os.path.join(d, 'npm')
        npm_version = None
        if os.path.isfile(npm):
            env = dict(os.environ)
            env['PATH'] = d + os.pathsep + env.get('PATH', '')
            rc3, nv, e3 = run([npm, '--version'], timeout=20, env=env)
            npm_version = nv.strip() if rc3 == 0 else None
        out.append({'path': pth, 'resolvedPath': rp, 'version': v1.strip(), 'arch': a2.strip() if rc2 == 0 else None,
                    'npmPath': npm if os.path.isfile(npm) else None, 'npmVersion': npm_version})
    return out[:12], login_path

node_candidates, login_shell_path = discover_node_candidates()

power = None
rc, so, se = run(['/usr/bin/pmset', '-g', 'batt'], timeout=10)
if rc == 0 and so:
    lines = so.splitlines()
    first = lines[0] if lines else ''
    source = 'ac' if 'AC Power' in first else ('battery' if 'Battery Power' in first else 'unknown')
    m = re.search(r'(\d+)%', so)
    percent = int(m.group(1)) if m else None
    sm = re.search(r'\d+%;\s*([^;\n]+)', so)
    state = sm.group(1).strip() if sm else None
    power = {'source': source, 'percent': percent, 'state': state, 'charging': state in ('charging', 'charged')}

storage = None
rc, so, se = run(['/bin/df', '-kP', home], timeout=10)
if rc == 0 and so:
    parts = so.splitlines()[-1].split()
    if len(parts) >= 4:
        avail = int(parts[3]) * 1024
        total = int(parts[1]) * 1024
        storage = {'path': '~', 'availableBytes': avail, 'availableGb': round(avail / 1024.0 ** 3, 1),
                   'totalBytes': total, 'totalGb': round(total / 1024.0 ** 3, 1)}
if storage is None:
    try:
        st = os.statvfs(home)
        avail = st.f_bavail * st.f_frsize
        total = st.f_blocks * st.f_frsize
        storage = {'path': '~', 'availableBytes': avail, 'availableGb': round(avail / 1024.0 ** 3, 1),
                   'totalBytes': total, 'totalGb': round(total / 1024.0 ** 3, 1)}
    except Exception:
        storage = None

vm = None
rc, so, se = run(['/usr/bin/vm_stat'], timeout=15)
if rc == 0 and so:
    mm = re.search(r'page size of (\d+) bytes', so)
    if mm:
        vm = {'pageSizeBytes': int(mm.group(1))}
        for label, key in [('Pages free', 'freePages'), ('Pages active', 'activePages'), ('Pages inactive', 'inactivePages'), ('Pages wired down', 'wiredPages'), ('Pages stored in compressor', 'compressorPages')]:
            x = re.search(label + r':\s+(\d+)\.', so)
            if x:
                vm[key] = int(x.group(1))

processes = None
rc, so, se = run(['/bin/ps', '-A', '-o', '%cpu=', '-o', 'rss='], timeout=15)
if rc == 0 and so:
    count = 0
    cpu = 0.0
    rss = 0
    for line in so.splitlines():
        parts = line.split()
        if len(parts) >= 2:
            try:
                cpu += float(parts[0])
                rss += int(parts[1])
                count += 1
            except Exception:
                pass
    processes = {'count': count, 'cpuPercentSum': round(cpu, 2), 'rssBytesSum': rss * 1024}

cpu_usage = None
rc, so, se = run(['/usr/bin/top', '-l', '1', '-n', '0'], timeout=20)
if rc == 0 and so:
    mm = re.search(r'CPU usage:\s*([\d.]+)% user,\s*([\d.]+)% sys,\s*([\d.]+)% idle', so)
    if mm:
        cpu_usage = {'userPercent': float(mm.group(1)), 'sysPercent': float(mm.group(2)), 'idlePercent': float(mm.group(3))}

gpus = []
rc, so, se = run([shutil.which('system_profiler') or '/usr/sbin/system_profiler', 'SPDisplaysDataType', '-json'], timeout=60)
if rc == 0 and so:
    try:
        data = json.loads(so)
        for item in data.get('SPDisplaysDataType', []) or []:
            gpus.append({
                'model': item.get('sppci_model') or item.get('_name'),
                'vendor': item.get('spdisplays_vendor'),
                'vram': item.get('spdisplays_vram') or item.get('_spdisplays_vram') or item.get('spdisplays_vram_shared'),
                'sharedMemory': bool(item.get('spdisplays_vram_shared')),
                'metal': item.get('spdisplays_mtlgpufamilysupport'),
            })
    except Exception:
        pass

ip = out(['/usr/sbin/ipconfig', 'getifaddr', 'en0'], timeout=10)
network = {'ipv4': {'en0': ip} if ip else {}}

uptime = None
bt = out(['/usr/sbin/sysctl', '-n', 'kern.boottime'], timeout=10)
if bt:
    mm = re.search(r'sec = (\d+)', bt)
    if mm:
        uptime = int(max(0, now - int(mm.group(1))))

mem_bytes = to_int(sysctl('hw.memsize'))
logical = to_int(sysctl('hw.logicalcpu'))
physical = to_int(sysctl('hw.physicalcpu'))

try:
    gpu_summary = ' + '.join(
        (g.get('model') or 'GPU') + (' ' + g.get('vram') if g.get('vram') else '') + (' (shared)' if g.get('sharedMemory') else '')
        for g in gpus)
except Exception:
    gpu_summary = None

provisioning = {'rootExists': os.path.isdir(root), 'directories': {}, 'currentTarget': None, 'node': None,
                'toolchainDirs': [], 'tmpFiles': [], 'workEntries': [], 'workloads': []}
for d in PLAN_DIRECTORIES:
    provisioning['directories'][d] = os.path.isdir(os.path.expanduser(d))
toolchains_root = os.path.join(root, 'toolchains')
if os.path.isdir(toolchains_root):
    try:
        names = sorted(os.listdir(toolchains_root))
        provisioning['toolchainDirs'] = [n for n in names if n != 'current' and os.path.isdir(os.path.join(toolchains_root, n)) and not n.startswith('.')][:30]
    except Exception:
        pass
tmp_root = os.path.join(root, 'tmp')
if os.path.isdir(tmp_root):
    try:
        provisioning['tmpFiles'] = sorted(os.listdir(tmp_root))[:60]
    except Exception:
        pass
current = os.path.join(toolchains_root, 'current')
if os.path.lexists(current):
    try:
        provisioning['currentTarget'] = os.path.basename(os.path.realpath(current))
    except Exception:
        provisioning['currentTarget'] = None
node_bin = os.path.join(current, 'bin', 'node')
if os.path.isfile(node_bin):
    rc1, v1, e1 = run([node_bin, '-v'], timeout=10)
    rc2, v2, e2 = run([node_bin, '-p', 'process.arch'], timeout=10)
    env = dict(os.environ)
    env['PATH'] = os.path.join(current, 'bin') + os.pathsep + env.get('PATH', '')
    rc3, v3, e3 = run([os.path.join(current, 'bin', 'npm'), '--version'], timeout=20, env=env)
    provisioning['node'] = {'version': v1.strip() if rc1 == 0 else None,
                            'arch': v2.strip() if rc2 == 0 else None,
                            'npmVersion': v3.strip() if rc3 == 0 else None}
work_root = os.path.join(root, 'work')
if os.path.isdir(work_root):
    try:
        for name in sorted(os.listdir(work_root))[:25]:
            pth = os.path.join(work_root, name)
            if os.path.isdir(pth):
                commit = None
                marker = os.path.join(pth, 'SOURCE_COMMIT')
                if os.path.isfile(marker):
                    try:
                        commit = open(marker).read().strip()
                    except Exception:
                        commit = None
                provisioning['workEntries'].append({'name': name, 'sourceCommit': commit})
    except Exception:
        pass
evidence_root = os.path.join(root, 'evidence')
if os.path.isdir(evidence_root):
    try:
        for name in sorted(os.listdir(evidence_root))[:80]:
            if name.startswith('workload-') and name.endswith('.json'):
                try:
                    doc = json.load(open(os.path.join(evidence_root, name)))
                    provisioning['workloads'].append({'file': name, 'commit': doc.get('commit'),
                                                       'passed': doc.get('passed') is True,
                                                       'exitCode': doc.get('exitCode')})
                except Exception:
                    pass
    except Exception:
        pass

collected = datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00', 'Z')
print(json.dumps({
    'schema': 'shall.device-inventory.v1',
    'collectedAt': collected,
    'home': home,
    'hostname': socket.gethostname(),
    'platform': 'darwin' if sys.platform == 'darwin' else ('linux' if sys.platform.startswith('linux') else sys.platform),
    'arch': platform.machine(),
    'os': {'name': 'macOS' if sys.platform == 'darwin' else platform.system(), 'version': out(['/usr/bin/sw_vers', '-productVersion']) or platform.release(), 'build': out(['/usr/bin/sw_vers', '-buildVersion']), 'kernel': platform.release()},
    'model': sysctl('hw.model'),
    'cpu': {'brand': sysctl('machdep.cpu.brand_string') or sysctl('hw.model'), 'physicalCores': physical, 'logicalCores': logical},
    'memoryBytes': mem_bytes,
    'memoryGb': round(mem_bytes / 1024.0 ** 3, 1) if mem_bytes else None,
    'storage': storage,
    'power': power,
    'gpu': gpus,
    'gpuSummary': gpu_summary,
    'loadAverage': [round(x, 2) for x in os.getloadavg()],
    'uptimeSeconds': uptime,
    'memoryStats': vm,
    'processes': processes,
    'cpuUsage': cpu_usage,
    'tools': tools,
    'nodeCandidates': node_candidates,
    'loginShellPath': login_shell_path,
    'network': network,
    'provisioning': provisioning,
}))
`;
}

async function probeInventory(host, remoteRoot = '~/vanthor', planDirectories = null) {
  const root = validateRemoteRoot(remoteRoot);
  const directories = planDirectories ?? defaultDirectories(root);
  const script = probeScript()
    .replace('__REMOTE_ROOT__', JSON.stringify(root))
    .replace('__PLAN_DIRECTORIES__', JSON.stringify(directories));
  const res = await sshExec(host, 'python3 -', { input: script, timeoutMs: 180000 });
  if (res.status !== 0) throw sshFailure(res, 'device inventory probe');
  let parsed;
  try { parsed = JSON.parse(res.stdout); } catch {
    throw new Error(`device inventory probe returned non-JSON output: ${truncate(res.stdout, 300)}`);
  }
  if (!parsed || typeof parsed !== 'object') throw new Error('device inventory probe returned an invalid object');
  parsed.schema = INVENTORY_SCHEMA;
  return parsed;
}

function summarizeProbe(probe) {
  return {
    hostname: probe.hostname,
    platform: probe.platform,
    arch: probe.arch,
    os: `${probe.os?.name} ${probe.os?.version} (${probe.os?.build})`,
    model: probe.model,
    cpu: `${probe.cpu?.brand} · ${probe.cpu?.physicalCores}c/${probe.cpu?.logicalCores}t`,
    memoryGb: probe.memoryGb,
    storageAvailableGb: probe.storage?.availableGb,
    power: probe.power ? `${probe.power.source} ${probe.power.percent}% ${probe.power.state ?? ''}`.trim() : null,
    gpu: probe.gpuSummary,
    tools: Object.fromEntries(Object.entries(probe.tools ?? {}).filter(([, v]) => v).map(([k, v]) => [k, v.version])),
    provisioning: {
      rootExists: probe.provisioning?.rootExists,
      currentTarget: probe.provisioning?.currentTarget,
      node: probe.provisioning?.node,
      workEntries: probe.provisioning?.workEntries,
      workloads: probe.provisioning?.workloads,
    },
  };
}

function observedState(probe, plan) {
  const prov = probe.provisioning ?? {};
  const dirs = prov.directories ?? {};
  const directoriesComplete = plan.directories.every((d) => dirs[d] === true);
  const sourceEntry = (prov.workEntries ?? []).find((e) => e.name === `vanthor-${plan.source.commit}` && e.sourceCommit === plan.source.commit);
  const wl = (prov.workloads ?? []).find((w) => w.commit === plan.workload.commit && w.passed === true) ?? null;
  if (plan.nodeSource?.mode === 'reuse-existing') {
    const match = (probe.nodeCandidates ?? []).find((c) => c.path === plan.nodeSource.path
      && c.version === plan.release.version && normalizeArch(c.arch) === plan.release.arch && c.npmVersion);
    return {
      directoriesComplete,
      node: match ? { version: match.version, arch: match.arch, npmVersion: match.npmVersion, path: match.path } : null,
      currentNodeLink: null,
      sourceCommit: sourceEntry ? plan.source.commit : null,
      workload: wl,
    };
  }
  return {
    directoriesComplete,
    node: prov.node ?? null,
    currentNodeLink: prov.currentTarget ?? null,
    sourceCommit: sourceEntry ? plan.source.commit : null,
    workload: wl,
  };
}

// ---------------------------------------------------------------------------
// Requirements and workload manifest
// ---------------------------------------------------------------------------

function requirementsFor(opts) {
  const tools = String(opts.requireTools ?? 'git,python3,curl').split(',').map((s) => s.trim()).filter(Boolean);
  const minCores = Number(opts.minCores ?? 4);
  const minMemory = Number(opts.minMemoryGb ?? 8);
  const minStorage = Number(opts.minStorageGb ?? 20);
  if (![minCores, minMemory, minStorage].every((n) => Number.isFinite(n) && n >= 0)) throw new UsageError('numeric requirement flags must be non-negative numbers');
  return {
    platform: opts.nodePlatform ?? 'darwin',
    arch: [normalizeArch(opts.nodeArch ?? 'x64')],
    minLogicalCores: minCores,
    minMemoryGb: minMemory,
    minAvailableStorageGb: minStorage,
    requireAcPower: !opts.allowBattery,
    requiredTools: [...new Set(tools)],
  };
}

function releaseFor(opts) {
  if (!opts.nodeSha256) throw new UsageError('--node-sha256 is required (pinned digest from the official SHASUMS256.txt)');
  return createNodeRelease({
    version: opts.nodeVersion ?? 'v24.15.0',
    platform: opts.nodePlatform ?? 'darwin',
    arch: opts.nodeArch ?? 'x64',
    sha256: opts.nodeSha256,
  });
}

function testFilesFor(opts) {
  const out = [];
  if (opts.testFilesFile) {
    const raw = fs.readFileSync(path.resolve(process.cwd(), opts.testFilesFile), 'utf8');
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch { parsed = null; }
    if (Array.isArray(parsed)) out.push(...parsed);
    else if (parsed && Array.isArray(parsed.testFiles)) out.push(...parsed.testFiles);
    else out.push(...raw.split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#')));
  }
  if (opts.testFiles) out.push(...String(opts.testFiles).split(',').map((s) => s.trim()).filter(Boolean));
  return [...new Set(out)];
}

function workspaceLinksFor(opts) {
  return opts.workspaceStoreLink ? [{ path: 'node_modules/@shall/shall-store', target: 'packages/shall-store' }] : [];
}

// ---------------------------------------------------------------------------
// Remote steps
// ---------------------------------------------------------------------------

async function createDirectories(host, plan, home) {
  const dirs = plan.directories.map((d) => absRemote(d, home));
  const lines = ['set -eu', 'umask 077'];
  for (const dir of dirs) lines.push(`mkdir -p ${q(dir)}`);
  for (const dir of dirs) lines.push(`chmod 700 ${q(dir)}`);
  const res = await sshScript(host, lines.join('\n'), { timeoutMs: 60000 });
  if (res.status !== 0) throw sshFailure(res, 'create-directories');
}

async function installNodeToolchain(host, plan, home) {
  const p = plan.paths;
  const r = plan.release;
  const toolchainsRoot = absRemote(p.toolchainsRoot, home);
  const tmpRoot = absRemote(p.tmpRoot, home);
  const toolchainDir = absRemote(p.toolchainDir, home);
  const archive = absRemote(p.archivePath, home);
  const current = absRemote(p.currentLink, home);
  const lines = [
    'set -eu',
    'umask 077',
    `mkdir -p ${q(toolchainsRoot)} ${q(tmpRoot)}`,
    `toolchain=${q(toolchainDir)}`,
    `archive=${q(archive)}`,
    `current=${q(current)}`,
    `expected=${q(r.sha256)}`,
    `url=${q(r.url)}`,
    `want_version=${q(r.version)}`,
    `want_arch=${q(r.arch)}`,
    'if [ -x "$toolchain/bin/node" ]; then',
    '  have_version=$("$toolchain/bin/node" -v 2>/dev/null || true)',
    '  have_arch=$("$toolchain/bin/node" -p \'process.arch\' 2>/dev/null || true)',
    '  if [ "$have_version" = "$want_version" ] && [ "$have_arch" = "$want_arch" ]; then',
    `    ln -sfn ${q(p.toolchainDirName)} "$current.next"`,
    '    mv -f "$current.next" "$current"',
    '    echo "toolchain-relinked"',
    '    exit 0',
    '  fi',
    '  echo "existing toolchain directory does not match the plan; refusing to overwrite" >&2',
    '  exit 24',
    'fi',
    'actual=""',
    'if [ -f "$archive" ]; then actual=$(shasum -a 256 "$archive" | awk \'{print $1}\'); fi',
    'if [ "$actual" = "$expected" ]; then',
    '  echo "archive-reused"',
    'else',
    '  rm -f "$archive.part"',
    `  curl -fL --retry 3 --retry-delay 2 --connect-timeout 20 --max-time 900 --proto '=https' --tlsv1.2 -o "$archive.part" "$url"`,
    '  actual=$(shasum -a 256 "$archive.part" | awk \'{print $1}\')',
    '  if [ "$actual" != "$expected" ]; then',
    '    echo "checksum-mismatch expected=$expected actual=$actual" >&2',
    '    rm -f "$archive.part"',
    '    exit 20',
    '  fi',
    '  mv -f "$archive.part" "$archive"',
    '  echo "archive-downloaded"',
    'fi',
    'actual=$(shasum -a 256 "$archive" | awk \'{print $1}\')',
    'if [ "$actual" != "$expected" ]; then echo "checksum-mismatch" >&2; exit 20; fi',
    'bytes=$(wc -c < "$archive" | tr -d " ")',
    'echo "archive-bytes=$bytes"',
    `staging=$(mktemp -d ${q(`${toolchainsRoot}/.staging-node.XXXXXX`)})`,
    'cleanup() { if [ -n "$staging" ]; then rm -rf "$staging"; fi; }',
    'trap cleanup EXIT HUP INT TERM',
    'tar -xzf "$archive" -C "$staging"',
    `src="$staging/${p.toolchainDirName}"`,
    'if [ ! -x "$src/bin/node" ]; then echo "staged Node binary missing" >&2; exit 21; fi',
    'stage_version=$("$src/bin/node" -v 2>&1) || { echo "staged Node failed to run" >&2; exit 22; }',
    'stage_arch=$("$src/bin/node" -p \'process.arch\' 2>&1) || exit 22',
    'if [ "$stage_version" != "$want_version" ] || [ "$stage_arch" != "$want_arch" ]; then echo "staged identity mismatch version=$stage_version arch=$stage_arch" >&2; exit 23; fi',
    `if [ -e ${q(toolchainDir)} ] || [ -L ${q(toolchainDir)} ]; then echo "toolchain target already exists" >&2; exit 24; fi`,
    'mv "$src" "$toolchain"',
    `ln -sfn ${q(p.toolchainDirName)} "$current.next"`,
    'mv -f "$current.next" "$current"',
    'trap - EXIT HUP INT TERM',
    'rm -rf "$staging"',
    'echo "installed"',
  ];
  const res = await sshScript(host, lines.join('\n'), { timeoutMs: 900000 });
  if (res.status !== 0) throw sshFailure(res, 'install-node-toolchain');
  return res.stdout.trim();
}

function parseKeyValueLines(text) {
  const out = {};
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

async function verifyNodeToolchain(host, plan, home, evidenceDir) {
  const p = plan.paths;
  const expected = plan.release;
  const reuse = plan.nodeSource?.mode === 'reuse-existing';
  const nodeBin = reuse ? plan.nodeSource.path : `${absRemote(p.currentLink, home)}/bin/node`;
  const npmBin = reuse
    ? (plan.nodeSource.npmPath ?? path.posix.join(path.posix.dirname(nodeBin), 'npm'))
    : `${absRemote(p.toolchainDir, home)}/bin/npm`;
  const nodeDir = path.posix.dirname(nodeBin);
  const lines = [
    'set -eu',
    'umask 077',
    `nodebin=${q(nodeBin)}`,
    `npmbin=${q(npmBin)}`,
    'version=$("$nodebin" -v)',
    'arch=$("$nodebin" -p \'process.arch\')',
    'node_platform=$("$nodebin" -p \'process.platform\')',
    `npm_version=$(PATH=${q(nodeDir)}:"$PATH" "$npmbin" --version)`,
  ];
  if (reuse) {
    lines.push('printf \'version=%s\\narch=%s\\nnodePlatform=%s\\nnpmVersion=%s\\n\' "$version" "$arch" "$node_platform" "$npm_version"');
  } else {
    const current = absRemote(p.currentLink, home);
    const archive = absRemote(p.archivePath, home);
    lines.push(
      `current=${q(current)}`,
      `archiv=${q(archive)}`,
      'current_target=$(basename "$(readlink "$current")")',
      'archive_sha=$(shasum -a 256 "$archiv" | awk \'{print $1}\')',
      'archive_bytes=$(wc -c < "$archiv" | tr -d " ")',
      'printf \'version=%s\\narch=%s\\nnodePlatform=%s\\nnpmVersion=%s\\ncurrentTarget=%s\\narchiveSha256=%s\\narchiveBytes=%s\\n\' "$version" "$arch" "$node_platform" "$npm_version" "$current_target" "$archive_sha" "$archive_bytes"',
    );
  }
  const res = await sshScript(host, lines.join('\n'), { timeoutMs: 120000 });
  if (res.status !== 0) throw sshFailure(res, 'verify-node-toolchain');
  const kv = parseKeyValueLines(res.stdout);
  const checks = {
    version: kv.version === expected.version,
    arch: normalizeArch(kv.arch) === expected.arch,
    platform: kv.nodePlatform === expected.platform,
    npm: Boolean(kv.npmVersion),
  };
  if (!reuse) {
    checks.currentLink = kv.currentTarget === p.toolchainDirName;
    checks.archiveChecksum = (kv.archiveSha256 ?? '').toLowerCase() === expected.sha256;
  }
  const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
  if (failed.length) {
    const error = new DeviceProvisioningError('node-verification-failed', `Node toolchain verification failed: ${failed.join(', ')}`);
    error.details = { kv, checks };
    throw error;
  }
  const base = {
    schema: 'shall.device-provisioning.node-toolchain.v1',
    observedAt: new Date().toISOString(),
    host,
    mode: reuse ? 'reuse-existing' : 'archive',
    release: expected,
    node: { version: kv.version, arch: kv.arch, platform: kv.nodePlatform, npmVersion: kv.npmVersion },
    checks,
  };
  const doc = reuse
    ? { ...base, reused: { path: nodeBin, npmPath: npmBin }, archive: null }
    : {
      ...base,
      archive: {
        path: p.archivePath,
        bytes: Number(kv.archiveBytes),
        sha256: { expected: expected.sha256, actual: (kv.archiveSha256 ?? '').toLowerCase(), ok: true },
      },
      installed: {
        toolchainDir: p.toolchainDir,
        currentLink: p.currentLink,
        currentTarget: kv.currentTarget,
        node: `${p.currentLink}/bin/node`,
      },
    };
  const evidenceDoc = sanitizeValue(doc, home);
  writeEvidence(evidenceDir, 'node-toolchain.json', evidenceDoc);
  await sshExec(host, `cat > ${q(absRemote(p.evidenceRoot, home) + '/node-toolchain.json')}`, { input: `${JSON.stringify(evidenceDoc, null, 2)}\n`, timeoutMs: 60000 });
  return doc;
}

async function syncSource(host, plan, home, evidenceDir) {
  const commit = plan.source.commit;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vanthor-device-source-'));
  const localArchive = path.join(tmpDir, 'source.tar.gz');
  try {
    const arch = spawnSync('git', ['archive', '--format=tar.gz', `--output=${localArchive}`, commit], {
      cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    });
    if (arch.status !== 0) throw new Error(`git archive ${commit} failed: ${truncate(arch.stderr, 400)}`);
    const bytes = fs.statSync(localArchive).size;
    const archiveSha256 = await hashFile(localArchive);
    const listing = spawnSync('tar', ['-tzf', localArchive], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const archiveFiles = listing.status === 0 ? listing.stdout.split('\n').filter((line) => line && !line.endsWith('/')).length : null;
    if (archiveFiles == null) throw new Error('could not list the local source archive');

    const remoteArchive = absRemote(plan.paths.sourceArchivePath, home);
    const remoteSource = absRemote(plan.paths.sourceDir, home);
    const put = await sshExec(host, `cat > ${q(remoteArchive)}`, { input: fs.readFileSync(localArchive), timeoutMs: 600000 });
    if (put.status !== 0) throw sshFailure(put, 'transfer source archive');

    const shaRes = await sshScript(host, `set -eu\nshasum -a 256 ${q(remoteArchive)} | awk '{print $1}'`);
    if (shaRes.status !== 0) throw sshFailure(shaRes, 'verify remote source archive');
    const remoteSha = shaRes.stdout.trim().toLowerCase();
    const cmp = compareSha256(archiveSha256, remoteSha);
    if (!cmp.ok) throw new DeviceProvisioningError('checksum-mismatch', 'Source archive checksum mismatch after transfer');

    const lines = [
      'set -eu',
      'umask 077',
      `source_dir=${q(remoteSource)}`,
      'staging="${source_dir}.staging-$$"',
      'if [ -e "$source_dir" ]; then echo "source directory already exists but did not carry the expected SOURCE_COMMIT" >&2; exit 30; fi',
      'cleanup() { if [ -n "$staging" ]; then rm -rf "$staging"; fi; }',
      'trap cleanup EXIT HUP INT TERM',
      'mkdir -p "$staging"',
      `tar -xzf ${q(remoteArchive)} -C "$staging"`,
      `printf '%s\\n' ${q(commit)} > "$staging/SOURCE_COMMIT"`,
      'mv "$staging" "$source_dir"',
      'trap - EXIT HUP INT TERM',
      'count=$(find "$source_dir" ! -type d | wc -l | tr -d \' \')',
      'printf \'sourceCommit=%s\\nfileCount=%s\\n\' "$(cat "$source_dir/SOURCE_COMMIT")" "$count"',
    ];
    const extract = await sshScript(host, lines.join('\n'), { timeoutMs: 600000 });
    if (extract.status !== 0) throw sshFailure(extract, 'extract source archive');
    const kv = parseKeyValueLines(extract.stdout);
    if (kv.sourceCommit !== commit) throw new DeviceProvisioningError('source-commit-mismatch', `SOURCE_COMMIT after extraction is ${kv.sourceCommit}`);
    const fileCount = Number(kv.fileCount);
    if (fileCount !== archiveFiles + 1) {
      throw new DeviceProvisioningError('source-file-count-mismatch', `extracted ${fileCount} files; expected ${archiveFiles + 1} (archive + SOURCE_COMMIT)`);
    }
    const doc = {
      schema: 'shall.device-provisioning.source-sync.v1',
      observedAt: new Date().toISOString(),
      host,
      commit,
      archive: { path: plan.paths.sourceArchivePath, bytes, sha256: archiveSha256, verifiedRemote: true },
      workDir: plan.paths.sourceDir,
      sourceCommitFile: plan.paths.sourceCommitFile,
      fileCount,
      archiveFileCount: archiveFiles,
      trackedOnly: true,
      gitHistoryIncluded: false,
    };
    writeEvidence(evidenceDir, 'source-sync.json', doc);
    await sshExec(host, `cat > ${q(absRemote(plan.paths.evidenceRoot, home) + '/source-sync.json')}`, { input: `${JSON.stringify(doc, null, 2)}\n`, timeoutMs: 60000 });
    return doc;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function runWorkload(host, plan, home, evidenceDir, nodeInfo) {
  const p = plan.paths;
  const sourceDir = absRemote(p.sourceDir, home);
  const reuse = plan.nodeSource?.mode === 'reuse-existing';
  const nodeBin = reuse ? plan.nodeSource.path : `${absRemote(p.currentLink, home)}/bin/node`;
  const toolchainBin = path.posix.dirname(nodeBin);
  const tapPath = absRemote(p.workloadTap, home);
  const stderrPath = tapPath.replace(/\.tap$/u, '.stderr.log');
  const lines = [
    'set -u',
    'umask 077',
    `cd ${q(sourceDir)} || exit 90`,
  ];
  for (const link of plan.workload.workspaceLinks) {
    const linkDir = path.posix.dirname(link.path);
    const relTarget = path.posix.relative(linkDir, link.target);
    lines.push(`mkdir -p ${q(absRemote(linkDir, home))}`);
    lines.push(`ln -sfn ${q(relTarget)} ${q(absRemote(link.path, home))}`);
  }
  lines.push(`start=$(${q(nodeBin)} -e 'process.stdout.write(String(Date.now()))') || exit 91`);
  const testArgs = plan.workload.testFiles.map(q).join(' ');
  lines.push(`env -i HOME="$HOME" PATH=${q(`${toolchainBin}:/usr/bin:/bin:/usr/sbin:/sbin`)} LC_ALL=C LANG=C TMPDIR="\${TMPDIR:-/tmp}" ${q(nodeBin)} --test --test-reporter=tap ${testArgs} > ${q(tapPath)} 2> ${q(stderrPath)}`);
  lines.push('code=$?');
  lines.push(`end=$(${q(nodeBin)} -e 'process.stdout.write(String(Date.now()))') || exit 91`);
  lines.push(`printf '__VANTHOR_WORKLOAD_START__ %s\\n__VANTHOR_WORKLOAD_END__ %s\\n' "$start" "$end" >&2`);
  lines.push(`cat ${q(tapPath)}`);
  lines.push('exit $code');
  const script = lines.join('\n') + '\n';

  const wallStart = Date.now();
  const res = await sshScript(host, script, { timeoutMs: 600000 });
  const wallMs = Date.now() - wallStart;
  const startMatch = /^__VANTHOR_WORKLOAD_START__ (\d+)/mu.exec(res.stderr);
  const endMatch = /^__VANTHOR_WORKLOAD_END__ (\d+)/mu.exec(res.stderr);
  writeEvidence(evidenceDir, 'workload.tap', res.stdout);
  writeEvidence(evidenceDir, 'workload.stderr.log', res.stderr);
  if (!startMatch || !endMatch) throw sshFailure(res, 'run-workload (missing timing markers)');
  const summary = parseNodeTestSummary(res.stdout);
  if (!summary) throw new DeviceProvisioningError('workload-summary-missing', 'Node TAP output did not contain a complete summary');
  const passed = res.status === 0 && summary.passed;
  const doc = {
    schema: DEVICE_PROVISIONING_WORKLOAD_SCHEMA,
    host,
    commit: plan.source.commit,
    observedAt: new Date().toISOString(),
    node: nodeInfo ? { version: nodeInfo.version, arch: nodeInfo.arch, platform: nodeInfo.platform, npmVersion: nodeInfo.npmVersion } : null,
    nodeSource: reuse ? { mode: 'reuse-existing', path: plan.nodeSource.path } : { mode: 'archive', toolchainDir: p.toolchainDir },
    startedAt: new Date(Number(startMatch[1])).toISOString(),
    finishedAt: new Date(Number(endMatch[1])).toISOString(),
    durationMs: Number(endMatch[1]) - Number(startMatch[1]),
    wallDurationMs: wallMs,
    exitCode: res.status,
    summary,
    passed,
    testFiles: plan.workload.testFiles,
    testFileCount: plan.workload.testFiles.length,
    workspaceLinks: plan.workload.workspaceLinks,
    tapLog: plan.paths.workloadTap,
    tapLocal: 'workload.tap',
    tapSha256: sha256Text(res.stdout),
    stderrLocal: 'workload.stderr.log',
    command: `node --test --test-reporter=tap ${plan.workload.testFiles.join(' ')}`,
    isolation: 'env -i, no credentials, no network dependency, temp dirs only',
  };
  writeEvidence(evidenceDir, 'workload-summary.json', doc);
  await sshExec(host, `cat > ${q(absRemote(p.workloadSummary, home))}`, { input: `${JSON.stringify(doc, null, 2)}\n`, timeoutMs: 60000 });
  if (!passed) {
    throw new DeviceProvisioningError('workload-failed', `Workload failed: exit=${res.status} pass=${summary.pass} fail=${summary.fail} skipped=${summary.skipped}`);
  }
  return doc;
}

async function attemptCurrentLinkRecovery(host, plan, home, previousTarget) {
  try {
    const current = absRemote(plan.paths.currentLink, home);
    const newTarget = plan.paths.toolchainDirName;
    let script;
    if (previousTarget && previousTarget !== newTarget) {
      script = `set -eu\ncurrent=${q(current)}\nif [ -L "$current" ]; then ln -sfn ${q(previousTarget)} "$current.next"; mv -f "$current.next" "$current"; echo restored-previous; else echo no-current; fi\n`;
    } else if (!previousTarget) {
      script = `set -eu\ncurrent=${q(current)}\nif [ -L "$current" ] && [ "$(basename "$(readlink "$current")")" = ${q(newTarget)} ]; then rm -f "$current"; echo removed-new-current; else echo left-current; fi\n`;
    } else {
      return;
    }
    const res = await sshScript(host, script, { timeoutMs: 60000 });
    log(`recovery: current link after failed step → ${res.status === 0 ? truncate(res.stdout, 80) : `recovery command failed (${res.status})`}`);
  } catch (error) {
    log(`recovery attempt failed: ${error.message}`);
  }
}

// ---------------------------------------------------------------------------
// Commands: inventory + provision
// ---------------------------------------------------------------------------

async function cmdInventory(opts) {
  const host = need(opts.host, '--host');
  const probe = await probeInventory(host, opts.remoteRoot ?? '~/vanthor');
  const safe = sanitizeValue(probe, probe.home);
  if (opts.out) writeEvidence(path.resolve(process.cwd(), path.dirname(opts.out)), path.basename(opts.out), safe);
  if (opts.json) process.stdout.write(`${JSON.stringify(safe, null, 2)}\n`);
  else process.stdout.write(`${JSON.stringify(summarizeProbe(safe), null, 2)}\n`);
  return 0;
}

async function cmdProvision(opts) {
  const host = need(opts.host, '--host');
  const evidenceDir = evidenceDirFor(opts);
  const remoteRoot = opts.remoteRoot ?? '~/vanthor';
  const commit = resolveCommit(opts.commit ?? 'HEAD');
  const release = releaseFor(opts);
  const requirements = requirementsFor(opts);
  const testFiles = testFilesFor(opts);
  if (testFiles.length === 0) throw new UsageError('provision needs --test-files or --test-files-file (a non-empty representative workload)');
  const workspaceLinks = workspaceLinksFor(opts);
  const startedAt = new Date().toISOString();
  const entries = [];
  const pushEntry = (entry) => { entries.push(entry); log(JSON.stringify(entry)); };

  let probe = null;
  let plan = null;
  let previousTarget = null;
  try {
    log(`preflight host=${host} commit=${commit} node=${release.version} ${release.platform}-${release.arch} sha256=${release.sha256.slice(0, 12)}…`);
    probe = await probeInventory(host, remoteRoot);
    writeEvidence(evidenceDir, 'inventory-before.json', sanitizeValue(probe, probe.home));
    const home = probe.home;
    plan = buildProvisioningPlan({
      inventory: probe, requirements, release, commit, testFiles, workspaceLinks, remoteRoot,
    });
    const validation = validateProvisioningPlan(plan);
    if (!validation.ok) throw new DeviceProvisioningError('invalid-plan', `Provisioning plan failed its safety validation: ${validation.issues.join('; ')}`);
    writeEvidence(evidenceDir, 'provision-plan.json', plan);
    writeEvidence(evidenceDir, 'workload-files.json', { schema: 'shall.device-provisioning.workload-files.v1', commit, testFiles, workspaceLinks });
    const forceSteps = [...(opts.forceStep ?? [])];
    if (plan.nodeSource?.mode === 'reuse-existing' && !forceSteps.includes('verify-node-toolchain')) forceSteps.push('verify-node-toolchain');
    const initial = reconcileProvisioningPlan(plan, observedState(probe, plan), { force: forceSteps });
    writeEvidence(evidenceDir, 'reconcile-initial.json', { schema: initial.schema, complete: initial.complete, pending: initial.pending, skipped: initial.skipped });

    if (opts.dryRun) {
      process.stdout.write(`${JSON.stringify({ dryRun: true, plan: 'provision-plan.json', commit, steps: initial.steps.map((s) => ({ id: s.id, action: s.action, reason: s.reason })) }, null, 2)}\n`);
      return 0;
    }

    previousTarget = probe.provisioning?.currentTarget ?? null;
    const priorNodeEligible = observedState(probe, plan).node;
    let nodeVerification = null;
    let sourceSync = null;
    let workloadResult = null;
    let nodeInfo = priorNodeEligible
      ? { version: priorNodeEligible.version, arch: priorNodeEligible.arch, platform: release.platform, npmVersion: priorNodeEligible.npmVersion }
      : null;

    for (const step of initial.steps) {
      if (step.action === 'skip') {
        pushEntry({ step: step.id, action: 'skip', reason: step.reason });
        continue;
      }
      const t0 = Date.now();
      log(`step ${step.id}: running`);
      try {
        if (step.id === 'create-directories') await createDirectories(host, plan, home);
        else if (step.id === 'install-node-toolchain') await installNodeToolchain(host, plan, home);
        else if (step.id === 'verify-node-toolchain') nodeVerification = await verifyNodeToolchain(host, plan, home, evidenceDir);
        else if (step.id === 'sync-source') sourceSync = await syncSource(host, plan, home, evidenceDir);
        else if (step.id === 'run-workload') workloadResult = await runWorkload(host, plan, home, evidenceDir, nodeInfo);
        if (nodeVerification) nodeInfo = nodeVerification.node;
        pushEntry({ step: step.id, action: 'run', status: 'ok', durationMs: Date.now() - t0 });
      } catch (error) {
        pushEntry({ step: step.id, action: 'run', status: 'failed', durationMs: Date.now() - t0, error: error.message });
        if (plan.nodeSource?.mode !== 'reuse-existing' && (step.id === 'verify-node-toolchain' || step.id === 'install-node-toolchain')) await attemptCurrentLinkRecovery(host, plan, home, previousTarget);
        throw error;
      }
    }

    const after = await probeInventory(host, remoteRoot);
    writeEvidence(evidenceDir, 'inventory-after.json', sanitizeValue(after, after.home));
    const afterObserved = observedState(after, plan);
    const finalReconcile = reconcileProvisioningPlan(plan, afterObserved);
    if (!finalReconcile.complete) {
      throw new DeviceProvisioningError('post-state-incomplete', `Post-provision state did not satisfy the plan; pending: ${finalReconcile.pending.join(', ')}`);
    }
    const afterNode = afterObserved.node ?? after.provisioning?.node ?? null;
    const result = {
      schema: 'shall.device-provisioning.result.v1',
      host,
      startedAt,
      completedAt: new Date().toISOString(),
      completed: true,
      commit,
      release,
      nodeSource: plan.nodeSource?.mode === 'reuse-existing'
        ? { mode: 'reuse-existing', path: plan.nodeSource.path }
        : { mode: 'archive' },
      node: afterNode ? { version: afterNode.version, arch: afterNode.arch, npmVersion: afterNode.npmVersion } : null,
      steps: entries,
      pendingAfter: [],
      evidence: ['inventory-before.json', 'inventory-after.json', 'provision-plan.json', 'node-toolchain.json', 'source-sync.json', 'workload-summary.json', 'workload.tap'],
    };
    writeEvidence(evidenceDir, 'provision-result.json', result);
    const logLines = entries.map((e) => JSON.stringify({ at: new Date().toISOString(), ...e })).join('\n') + '\n';
    await sshExec(host, `cat >> ${q(`${absRemote(plan.paths.logsRoot, home)}/provision.log`)}`, { input: logLines, timeoutMs: 60000 });
    await sshExec(host, `cat > ${q(`${absRemote(plan.paths.evidenceRoot, home)}/provision-result.json`)}`, { input: `${JSON.stringify(result, null, 2)}\n`, timeoutMs: 60000 });
    log(`provision complete: commit=${commit} node=${afterNode?.version} arch=${afterNode?.arch} npm=${afterNode?.npmVersion}`);
    process.stdout.write(`${JSON.stringify({ completed: true, commit, nodeSource: result.nodeSource, node: result.node, workload: workloadResult ? { passed: workloadResult.passed, summary: workloadResult.summary, durationMs: workloadResult.durationMs } : null, source: sourceSync ? { commit: sourceSync.commit, fileCount: sourceSync.fileCount } : null }, null, 2)}\n`);
    return 0;
  } catch (error) {
    const failure = {
      schema: 'shall.device-provisioning.result.v1',
      host,
      startedAt,
      completedAt: new Date().toISOString(),
      completed: false,
      commit,
      steps: entries,
      error: { name: error.name, code: error.code ?? null, message: error.message },
    };
    try { writeEvidence(evidenceDir, 'provision-result.json', failure); } catch { /* evidence write must not mask the failure */ }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Commands: register (local Dev API) + token file handling
// ---------------------------------------------------------------------------

function defaultTokenFile(nodeName) {
  return path.join(os.homedir(), 'Library', 'Application Support', 'shall-control-center-dev', 'compute-nodes', `${nodeName}.token`);
}

function ensureOutsideRepo(file) {
  const resolved = path.resolve(file);
  const repo = path.resolve(REPO_ROOT);
  if (resolved === repo || resolved.startsWith(repo + path.sep)) throw new Error('refusing to store a worker token inside the repository');
  return resolved;
}

function saveTokenFile(file, token) {
  const resolved = ensureOutsideRepo(file);
  const dir = path.dirname(resolved);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch { /* best effort */ }
  const tmp = `${resolved}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, `${String(token).trim()}\n`, { mode: 0o600, flag: 'wx' });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, resolved);
  fs.chmodSync(resolved, 0o600);
  const mode = fs.statSync(resolved).mode & 0o777;
  if (mode !== 0o600) throw new Error(`token file mode is ${mode.toString(8)}; expected 600`);
  return { resolved, mode };
}

function readTokenFile(file) {
  const resolved = ensureOutsideRepo(expandLocalTilde(file));
  const stat = fs.statSync(resolved);
  const mode = stat.mode & 0o777;
  if (mode !== 0o600) throw new Error(`token file ${resolved} has mode ${mode.toString(8)}; expected 600`);
  const token = fs.readFileSync(resolved, 'utf8').trim();
  if (!token) throw new Error('token file is empty');
  return { resolved, token };
}

function tokenFileDisplay(file) {
  const home = os.homedir();
  return file.startsWith(`${home}/`) ? `~/${file.slice(home.length + 1)}` : file;
}

async function apiJson(apiUrl, method, pathname, body) {
  const base = apiUrl.endsWith('/') ? apiUrl : `${apiUrl}/`;
  const url = new URL(pathname.replace(/^\//u, ''), base).toString();
  const res = await fetch(url, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: parseJsonMaybe(text), text };
}

function sanitizeNode(node) {
  if (!node || typeof node !== 'object') return null;
  const copy = {};
  for (const key of ['id', 'ownerUserId', 'name', 'os', 'arch', 'cpuCores', 'memoryGb', 'gpu', 'localRuntimes', 'installedModels', 'supportedTools', 'availableStorageGb', 'networkHealth', 'supportedClassifications', 'executionPermissions', 'availabilitySchedule', 'maxConcurrentLeases', 'status', 'workerAuthConfigured', 'workerTokenIssuedAt', 'workerTokenExpiresAt', 'workerTokenMaxAgeMs', 'lastHeartbeatAt', 'createdAt', 'updatedAt']) {
    if (key in node) copy[key] = node[key];
  }
  return copy;
}

function describeGpus(gpus) {
  if (!Array.isArray(gpus) || gpus.length === 0) return null;
  return gpus.map((g) => {
    let text = g.model || 'GPU';
    if (g.vram) text += ` ${g.vram}`;
    if (g.sharedMemory) text += ' (shared)';
    return text;
  }).join(' + ').slice(0, 300);
}

async function cmdRegister(opts) {
  const apiUrl = need(opts.apiUrl, '--api-url');
  const nodeName = need(opts.nodeName, '--node-name');
  const invFile = need(opts.inventoryFile, '--inventory-file');
  const inventory = readJsonFile(invFile);
  const evidenceDir = evidenceDirFor(opts);
  const provNode = inventory.provisioning?.node;
  const existingNode = (inventory.nodeCandidates ?? []).find((c) => c.version && c.npmVersion) ?? null;
  const tools = inventory.tools ?? {};
  const supportedTools = ['git', 'python3', 'node', 'npm', 'clang', 'swiftc'].filter((name) => {
    if (name === 'node') return Boolean(provNode?.version || existingNode?.version);
    if (name === 'npm') return Boolean(provNode?.npmVersion || existingNode?.npmVersion);
    return Boolean(tools[name]?.path || tools[name]?.version);
  });
  const payload = {
    name: nodeName,
    os: `${inventory.os?.name ?? 'macOS'} ${inventory.os?.version ?? ''}${inventory.os?.build ? ` (${inventory.os.build})` : ''}`.trim(),
    arch: normalizeArch(inventory.arch),
    cpuCores: inventory.cpu?.logicalCores ?? null,
    memoryGb: inventory.memoryGb ?? null,
    gpu: describeGpus(inventory.gpu),
    localRuntimes: [],
    installedModels: [],
    supportedTools,
    availableStorageGb: inventory.storage?.availableGb ?? null,
    supportedClassifications: ['project_internal'],
    executionPermissions: {},
    availabilitySchedule: null,
    maxConcurrentLeases: 1,
  };
  if (payload.memoryGb != null) payload.memoryGb = Math.round(Number(payload.memoryGb) * 10) / 10;

  const list = await apiJson(apiUrl, 'GET', '/api/v1/compute/nodes');
  if (list.status !== 200 || !Array.isArray(list.json?.nodes)) throw new Error(`GET compute nodes failed: HTTP ${list.status} ${list.json?.error ?? ''}`);
  let node = list.json.nodes.find((n) => n.name === nodeName) ?? null;
  let created = false;
  let token = null;
  let tokenAction = 'reused-existing-file';
  const tokenFileArg = opts.tokenFile ?? defaultTokenFile(nodeName);
  const tokenFile = path.resolve(process.cwd(), expandLocalTilde(tokenFileArg));
  ensureOutsideRepo(tokenFile);
  let rawNode = node;

  if (!node) {
    const res = await apiJson(apiUrl, 'POST', '/api/v1/compute/nodes', payload);
    if (res.status !== 201) throw new Error(`compute node registration failed: HTTP ${res.status} ${res.json?.error ?? ''}`.trim());
    rawNode = res.json;
    token = res.json?.workerToken ?? null;
    if (!token) throw new Error('registration succeeded but the API response did not include workerToken');
    node = rawNode;
    created = true;
    tokenAction = 'registered-response';
  } else if (opts.rotateToken || !fs.existsSync(tokenFile)) {
    const res = await apiJson(apiUrl, 'POST', `/api/v1/compute/nodes/${encodeURIComponent(node.id)}/token`, {});
    if (res.status !== 200) throw new Error(`compute node token rotation failed: HTTP ${res.status} ${res.json?.error ?? ''}`.trim());
    token = res.json?.workerToken ?? null;
    if (!token) throw new Error('token rotation succeeded but the API response did not include workerToken');
    rawNode = res.json;
    tokenAction = 'rotated';
  }

  let tokenFileMode = null;
  if (token) {
    const saved = saveTokenFile(tokenFileArg, token);
    tokenFileMode = (saved.mode & 0o777).toString(8).padStart(3, '0');
  } else if (fs.existsSync(tokenFile)) {
    tokenFileMode = (fs.statSync(tokenFile).mode & 0o777).toString(8).padStart(3, '0');
    if (tokenFileMode !== '600') throw new Error(`existing token file mode is ${tokenFileMode}; expected 600`);
  } else {
    throw new Error('node already exists but no token file was available; rerun with --rotate-token to issue one');
  }

  const safeNode = sanitizeNode(rawNode);
  const doc = {
    schema: 'shall.device-provisioning.node-registration.v1',
    observedAt: new Date().toISOString(),
    apiUrl,
    nodeName,
    created,
    tokenAction,
    tokenFile: tokenFileDisplay(tokenFile),
    tokenFileMode,
    payload,
    node: safeNode,
  };
  writeEvidence(evidenceDir, 'node-registration.json', doc);
  process.stdout.write(`${JSON.stringify({ nodeId: safeNode?.id ?? null, name: safeNode?.name ?? null, status: safeNode?.status ?? null, created, tokenAction, tokenFile: doc.tokenFile, tokenFileMode }, null, 2)}\n`);
  return 0;
}

// ---------------------------------------------------------------------------
// Commands: heartbeat (local Dev API, optionally from the device via a
// loopback-only SSH reverse tunnel)
// ---------------------------------------------------------------------------

async function waitForFreePort(host) {
  const script = "import socket\ns=socket.socket(); s.bind(('127.0.0.1',0)); print(s.getsockname()[1]); s.close()\n";
  const res = await sshExec(host, 'python3 -', { input: script, timeoutMs: 30000 });
  if (res.status !== 0) throw sshFailure(res, 'choose remote loopback port');
  const port = Number(res.stdout.trim());
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('could not choose a remote loopback port');
  return port;
}

function parseHeartbeatOutput(text) {
  const m = /\n?__HTTP_STATUS__:(\d{3})\s*$/u.exec(text);
  if (!m) return { status: null, json: parseJsonMaybe(text), text };
  const body = text.slice(0, m.index).trim();
  return { status: Number(m[1]), json: parseJsonMaybe(body), text: body };
}

async function cmdHeartbeat(opts) {
  const apiUrl = need(opts.apiUrl, '--api-url');
  const nodeId = need(opts.nodeId, '--node-id');
  const tokenFileArg = need(opts.tokenFile, '--token-file');
  const evidenceDir = evidenceDirFor(opts);
  const { token } = readTokenFile(tokenFileArg);
  const body = { networkHealth: 'online' };
  if (opts.availableStorageGb != null) body.availableStorageGb = Number(opts.availableStorageGb);
  else if (opts.inventoryFile) {
    const inv = readJsonFile(opts.inventoryFile);
    if (inv.storage?.availableGb != null) body.availableStorageGb = inv.storage.availableGb;
  }
  const before = await apiJson(apiUrl, 'GET', `/api/v1/compute/nodes/${encodeURIComponent(nodeId)}`);
  if (before.status !== 200) throw new Error(`GET compute node failed: HTTP ${before.status} ${before.json?.error ?? ''}`.trim());
  const previousHeartbeat = before.json?.lastHeartbeatAt ?? null;
  const bodyJson = JSON.stringify(body);
  let result;
  let via = 'local-curl';
  let tunnel = null;

  if (opts.viaSsh) {
    const u = new URL(apiUrl);
    if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(u.hostname)) throw new UsageError('--via-ssh only supports a loopback apiUrl');
    const localPort = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
    const remotePort = await waitForFreePort(opts.viaSsh);
    const urlInDevice = `http://127.0.0.1:${remotePort}/api/v1/compute/nodes/${encodeURIComponent(nodeId)}/heartbeat`;
    const script = [
      'set -eu',
      'IFS= read -r VANTHOR_WORKER_TOKEN',
      `curl -sS --max-time 20 -X POST -H "x-compute-worker-token: $VANTHOR_WORKER_TOKEN" -H 'content-type: application/json' --data-raw ${q(bodyJson)} -w '\\n__HTTP_STATUS__:%{http_code}' ${q(urlInDevice)}`,
    ].join('\n');
    // The script is passed as the remote command string (`sh -c '...'`) so
    // stdin carries ONLY the secret. `sh -s` would buffer stdin and the token
    // line could be executed as a command instead of being read by `read`.
    const res = await sshExec(opts.viaSsh, `sh -c ${q(script)}`, {
      input: `${token}\n`,
      timeoutMs: 60000,
      extraArgs: ['-R', `127.0.0.1:${remotePort}:127.0.0.1:${localPort}`, '-o', 'ExitOnForwardFailure=yes'],
    });
    if (res.status !== 0) throw sshFailure(res, 'heartbeat from device via SSH');
    result = parseHeartbeatOutput(res.stdout);
    via = 'ssh-reverse-loopback-tunnel';
    tunnel = { host: opts.viaSsh, remoteLoopbackPort: remotePort, localPort, hostKeyChecking: 'strict', agentForwarding: false };
  } else {
    const curl = spawnSync('curl', [
      '-sS', '--max-time', '20', '-X', 'POST', '--config', '-',
      '-H', 'content-type: application/json', '--data-raw', bodyJson,
      '-w', '\n__HTTP_STATUS__:%{http_code}', `${apiUrl.replace(/\/$/u, '')}/api/v1/compute/nodes/${encodeURIComponent(nodeId)}/heartbeat`,
    ], { input: `header = "x-compute-worker-token: ${token}"\n`, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    if (curl.status !== 0) throw new Error(`heartbeat curl failed: ${truncate(curl.stderr, 400)}`);
    result = parseHeartbeatOutput(curl.stdout);
  }

  if (result.status !== 200) {
    throw new Error(`heartbeat failed: HTTP ${result.status} ${result.json?.error ?? truncate(result.text, 300)}`);
  }
  const after = await apiJson(apiUrl, 'GET', `/api/v1/compute/nodes/${encodeURIComponent(nodeId)}`);
  if (after.status !== 200) throw new Error(`GET compute node after heartbeat failed: HTTP ${after.status}`);
  const safeNode = sanitizeNode(after.json);
  const verified = safeNode?.networkHealth === 'online' && Boolean(safeNode?.lastHeartbeatAt) && safeNode.lastHeartbeatAt !== previousHeartbeat;
  const doc = {
    schema: 'shall.device-provisioning.heartbeat.v1',
    observedAt: new Date().toISOString(),
    apiUrl,
    nodeId,
    via,
    tunnel,
    httpStatus: result.status,
    requestBody: body,
    previousLastHeartbeatAt: previousHeartbeat,
    node: safeNode,
    verified: { networkHealthOnline: safeNode?.networkHealth === 'online', lastHeartbeatAdvanced: Boolean(safeNode?.lastHeartbeatAt) && safeNode.lastHeartbeatAt !== previousHeartbeat },
  };
  writeEvidence(evidenceDir, 'heartbeat.json', doc);
  process.stdout.write(`${JSON.stringify({ nodeId, httpStatus: result.status, via, networkHealth: safeNode?.networkHealth, lastHeartbeatAt: safeNode?.lastHeartbeatAt, previousLastHeartbeatAt: previousHeartbeat, lastHeartbeatAdvanced: doc.verified.lastHeartbeatAdvanced }, null, 2)}\n`);
  if (!verified) throw new Error('heartbeat returned 200 but the node view did not advance to online/lastHeartbeatAt');
  return 0;
}

// ---------------------------------------------------------------------------
// Commands: rollback (dry-run by default; --apply is explicit)
// ---------------------------------------------------------------------------

function rollbackScriptForAction(action, root) {
  const p = action.path;
  if (typeof p !== 'string' || !p.startsWith(`${root}/`) || p.includes('..')) throw new DeviceProvisioningError('unsafe-rollback-path', `refusing rollback path ${p}`);
  if (action.op === 'switch-symlink') {
    return `if [ -L ${q(p)} ]; then ln -sfn ${q(action.target)} ${q(`${p}.next`)}; mv -f ${q(`${p}.next`)} ${q(p)}; fi`;
  }
  if (action.op === 'remove-symlink-if-target') {
    return `if [ -L ${q(p)} ] && [ "$(basename "$(readlink ${q(p)})")" = ${q(action.expectedTarget)} ]; then rm -f ${q(p)}; fi`;
  }
  if (action.op === 'remove-directory') {
    if (action.requireCommitMarker) {
      return `if [ -d ${q(p)} ] && [ "$(cat ${q(`${p}/SOURCE_COMMIT`)} 2>/dev/null || true)" = ${q(action.requireCommitMarker)} ]; then rm -rf ${q(p)}; fi`;
    }
    return `if [ -d ${q(p)} ]; then rm -rf ${q(p)}; fi`;
  }
  if (action.op === 'remove-file') return `rm -f ${q(p)}`;
  throw new DeviceProvisioningError('unknown-rollback-op', `unknown rollback action ${action.op}`);
}

async function cmdRollback(opts) {
  const host = need(opts.host, '--host');
  const remoteRoot = opts.remoteRoot ?? '~/vanthor';
  const commit = resolveCommit(opts.commit ?? 'HEAD');
  const release = releaseFor(opts);
  const testFiles = testFilesFor(opts);
  const workspaceLinks = workspaceLinksFor(opts);
  const evidenceDir = evidenceDirFor(opts);
  const probe = await probeInventory(host, remoteRoot);
  // Rollback planning must not be blocked by a device that became temporarily
  // slower or lost an optional tool. Paths and release are still pinned.
  const permissive = { ...requirementsFor(opts), minLogicalCores: 0, minMemoryGb: 0, minAvailableStorageGb: 0, requireAcPower: false, requiredTools: [] };
  const plan = buildProvisioningPlan({ inventory: probe, requirements: permissive, release, commit, testFiles, workspaceLinks, remoteRoot });
  const prov = probe.provisioning ?? {};
  const archiveName = path.posix.basename(plan.paths.archivePath);
  const sourceArchiveName = path.posix.basename(plan.paths.sourceArchivePath);
  const created = {
    nodeToolchain: plan.nodeSource?.mode === 'archive' && (prov.toolchainDirs ?? []).includes(plan.paths.toolchainDirName),
    sourceDirectory: (prov.workEntries ?? []).some((e) => e.name === `vanthor-${plan.source.commit}` && e.sourceCommit === plan.source.commit),
    archive: (prov.tmpFiles ?? []).includes(archiveName),
    sourceArchive: (prov.tmpFiles ?? []).includes(sourceArchiveName),
  };
  const dryRun = !opts.apply;
  const rollback = planRollback({ plan, created, dryRun });
  const doc = { ...rollback, created, host, commit: plan.source.commit, node: { version: release.version, arch: release.arch } };
  writeEvidence(evidenceDir, 'rollback-plan.json', doc);
  process.stdout.write(`${JSON.stringify(doc, null, 2)}\n`);
  if (!opts.apply) return 0;
  const home = probe.home;
  const absRoot = absRemote(plan.remoteRoot, home);
  const lines = ['set -eu', 'umask 077'];
  for (const action of rollback.actions) {
    const absoluteAction = { ...action, path: absRemote(action.path, home) };
    lines.push(rollbackScriptForAction(absoluteAction, absRoot));
  }
  if (rollback.actions.length) {
    const res = await sshScript(host, lines.join('\n'), { timeoutMs: 300000 });
    if (res.status !== 0) throw sshFailure(res, 'rollback --apply');
  }
  const after = await probeInventory(host, remoteRoot);
  writeEvidence(evidenceDir, 'inventory-after-rollback.json', sanitizeValue(after, after.home));
  return 0;
}

// ---------------------------------------------------------------------------
// Entrypoint
// ---------------------------------------------------------------------------

async function main(argv) {
  const opts = parseCli(argv);
  if (opts.help || argv.length === 0) { process.stdout.write(HELP); return 0; }
  const command = opts._[0];
  if (command === 'inventory') return cmdInventory(opts);
  if (command === 'provision') return cmdProvision(opts);
  if (command === 'register') return cmdRegister(opts);
  if (command === 'heartbeat') return cmdHeartbeat(opts);
  if (command === 'rollback') return cmdRollback(opts);
  throw new UsageError(`unknown command: ${command}`);
}

const invokedAsCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedAsCli) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((error) => {
    if (error instanceof UsageError) {
      process.stderr.write(`usage error: ${error.message}\n`);
      process.exitCode = 2;
    } else {
      process.stderr.write(`error${error?.code ? ` [${error.code}]` : ''}: ${error?.message ?? String(error)}\n`);
      process.exitCode = 1;
    }
  });
}

export { main };
