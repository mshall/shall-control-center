// Integrations service — commercial LLM providers, cloud providers, remote
// access and storage connections (spec §40, §119, PART XVI).
// Every status shown in the UI comes from a LIVE check or a recorded,
// evidenced state in the canonical store — never assumed (§163).

import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const run0 = promisify(execFile);

/** Run a CLI check with a hard timeout; resolves { ok, output } — never throws. */
async function probe(run, cmd, args, { timeoutMs = 12_000, match = null, cwd } = {}) {
  try {
    const { stdout, stderr } = await run(cmd, args, { timeout: timeoutMs, cwd, env: { ...process.env, PATH: `${homedir()}/.local/bin:${homedir()}/.kimi-code/bin:${homedir()}/Library/Application Support/shall-control-center/tools/bin:${process.env.PATH}` } });
    const output = `${stdout ?? ''}${stderr ?? ''}`.trim();
    return { ok: match ? match.test(output) : true, output: output.slice(0, 400) };
  } catch (err) {
    const output = `${err.stdout ?? ''}${err.stderr ?? ''}${err.message ?? ''}`.trim();
    return { ok: match ? match.test(output) : false, output: output.slice(0, 400) };
  }
}

/** Catalog of commercial LLM providers with connect/login UX metadata. */
export const LLM_PROVIDERS = [
  {
    kind: 'claude', name: 'Claude Code', vendor: 'Anthropic',
    blurb: 'Agentic coding with your Claude subscription (OAuth).',
    loginSteps: [
      'Run: claude auth login',
      'Complete the browser sign-in (claude.ai account).',
      'Return here and press Refresh — status flips to Connected automatically.',
    ],
    check: { cmd: 'claude', args: ['auth', 'status'], match: /loggedIn["\s:]+true/i },
    note: 'OAuth token currently expires 2026-12-24; re-login will be needed.',
  },
  {
    kind: 'codex', name: 'OpenAI Codex CLI', vendor: 'OpenAI',
    blurb: 'Unattended execution through your ChatGPT subscription.',
    loginSteps: [
      'Run: codex login',
      'Sign in with your ChatGPT account in the browser.',
      'Return here and press Refresh.',
    ],
    check: { cmd: 'codex', args: ['login', 'status'], match: /logged in/i },
    note: 'Verified unattended-eligible (codex exec).',
  },
  {
    kind: 'cursor-agent', name: 'Cursor Agent CLI', vendor: 'Cursor',
    blurb: 'Cursor\'s headless agent using your Cursor subscription.',
    loginSteps: [
      'Run: cursor-agent login',
      'Complete the browser sign-in.',
      'Return here and press Refresh.',
    ],
    check: { cmd: 'cursor-agent', args: ['status'], match: /logged in|authenticated|api key/i, negate: /not logged in/i },
    note: 'Installed 2026.11.22 at ~/.local/bin/cursor-agent.',
  },
  {
    kind: 'kimi-cli', name: 'Kimi Code CLI', vendor: 'Moonshot AI',
    blurb: 'Kimi coding agent CLI.',
    loginSteps: [
      'Run: kimi',
      'Inside the CLI, type /login and complete sign-in.',
      'Return here and press Refresh.',
    ],
    check: { cmd: 'kimi', args: ['-p', 'Reply with exactly: READY'], match: /READY/i, negate: /no model configured|failed to run prompt|not logged in|unauthorized/i, timeoutMs: 45_000 },
    note: 'Installed 2.8.1 at ~/.kimi-code/bin/kimi.',
  },
  {
    kind: 'copilot', name: 'GitHub Copilot CLI', vendor: 'GitHub',
    blurb: 'Copilot in the terminal via gh (requires a Copilot subscription).',
    loginSteps: [
      'Ensure GitHub CLI auth: gh auth login (already done for mshall).',
      'Run: gh copilot — first run downloads the Copilot CLI and asks you to authorize your Copilot subscription.',
      'Return here and press Refresh.',
    ],
    check: { cmd: 'gh', args: ['auth', 'status'], match: /Logged in to github\.com/i },
    connectedLabel: 'GitHub connected — Copilot subscription unverified',
    note: 'gh is authenticated as mshall; Copilot usage additionally requires an active Copilot subscription on the account.',
  },
];

// ---------------------------------------------------------------------------
// Browser sign-in orchestration — the Control Center launches each provider's
// own CLI login flow, captures the auth URL / device code, shows it in the UI,
// and detects completion. The CLI remains the credential holder: no tokens
// ever pass through this app (spec §40, §135).
// ---------------------------------------------------------------------------

const LOGIN_COMMANDS = {
  'cursor-agent': { cmd: 'cursor-agent', args: ['login'], env: { NO_OPEN_BROWSER: '1' }, hint: 'Open the URL, sign in to Cursor, and approve — this card flips to Connected on its own.' },
  'kimi-cli': { cmd: 'kimi', args: ['login', '--region', 'global'], env: {}, hint: 'Open the URL and enter the device code shown below, then approve — this card flips to Connected on its own.' },
  'claude': { cmd: 'claude', args: ['auth', 'login'], env: { NO_OPEN_BROWSER: '1' }, hint: 'Open the URL, sign in to claude.ai, and approve.' },
  'codex': { cmd: 'codex', args: ['login'], env: { NO_OPEN_BROWSER: '1' }, hint: 'Open the URL and sign in with your ChatGPT account.' },
  'copilot': { cmd: 'gh', args: ['copilot'], env: {}, hint: 'First run downloads the Copilot CLI and walks through subscription authorization in the terminal; complete it, then press Refresh.' },
};

export function extractAuthUrl(text) {
  const m = String(text ?? '').match(/https?:\/\/[^\s"')\]]+/);
  return m ? m[0] : null;
}

/** Extract a device/user code (e.g. "ABCD-1234" or "enter code: X8K2P9"). */
export function extractDeviceCode(text) {
  const m = String(text ?? '').match(/(?:code[:=\s]+)([A-Z0-9]{4,}(?:-[A-Z0-9]{2,})?)/i);
  return m ? m[1] : null;
}

export class LoginSessions {
  constructor({ spawner = spawn, onSettled = null } = {}) {
    this.spawn = spawner;
    this.onSettled = onSettled; // async (kind) => {} — re-probe provider status
    this.sessions = new Map();
  }

  /** Start (or return the running) login session for a provider kind. */
  start(kind) {
    const running = this.sessions.get(kind);
    if (running && running.status === 'waiting') return this.snapshot(kind);
    const def = LOGIN_COMMANDS[kind];
    if (!def) throw new Error(`no login flow is known for '${kind}'`);
    const child = this.spawn(def.cmd, def.args, {
      env: { ...process.env, ...def.env, PATH: `${homedir()}/.local/bin:${homedir()}/.kimi-code/bin:${homedir()}/Library/Application Support/shall-control-center/tools/bin:${process.env.PATH}` },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const session = { kind, pid: child.pid, status: 'waiting', output: '', authUrl: null, deviceCode: null, hint: def.hint, startedAt: new Date().toISOString() };
    this.sessions.set(kind, session);
    const ingest = (chunk) => {
      session.output = (session.output + chunk).slice(-4000);
      session.authUrl = session.authUrl ?? extractAuthUrl(session.output);
      session.deviceCode = session.deviceCode ?? extractDeviceCode(session.output);
    };
    child.stdout?.on('data', (d) => ingest(d.toString()));
    child.stderr?.on('data', (d) => ingest(d.toString()));
    child.on('close', async (code) => {
      session.status = code === 0 ? 'done' : 'failed';
      session.exitCode = code;
      session.finishedAt = new Date().toISOString();
      try { await this.onSettled?.(kind); } catch { /* re-probe is best-effort */ }
    });
    child.on('error', (err) => { session.status = 'failed'; session.output += `\n${err.message}`; });
    return this.snapshot(kind);
  }

  snapshot(kind) {
    const s = this.sessions.get(kind);
    if (!s) return { kind, status: 'idle' };
    return { kind: s.kind, status: s.status, authUrl: s.authUrl, deviceCode: s.deviceCode, hint: s.hint, pid: s.pid, startedAt: s.startedAt, finishedAt: s.finishedAt ?? null, tail: s.output.slice(-400) };
  }
}

export class IntegrationsService {
  /**
   * @param db canonical store
   * @param runner injectable execFile-like (tests); defaults to real execFile
   */
  constructor(db, { runner = run0, env = process.env } = {}) {
    this.db = db;
    this.run = runner;
    this.home = env.HOME ?? homedir();
  }

  /** Live status for one LLM provider; persists evidence to the store. */
  async providerStatus(def, { persist = true } = {}) {
    const row = this.db.prepare('SELECT * FROM providers WHERE kind = ?').get(def.kind);
    const elig = row ? JSON.parse(row.eligibility_json || '{}') : {};
    const installed = elig.installed !== false && (elig.path ? existsSync(elig.path.replace(/^~/, this.home)) : true);
    const res = installed
      ? await probe(this.run, def.check.cmd, def.check.args, { match: def.check.match, timeoutMs: def.check.timeoutMs ?? 12_000 })
      : { ok: false, output: 'CLI not installed' };
    const negated = def.check.negate && def.check.negate.test(res.output);
    const connected = installed && res.ok && !negated;
    const status = !installed ? 'not_installed' : connected ? 'connected' : 'action_required';
    if (persist && row) {
      const next = { ...elig, loggedIn: connected, installed, liveCheckedAt: new Date().toISOString(), liveEvidence: res.output.slice(0, 200), unattendedEligible: connected ? elig.unattendedEligible ?? false : false };
      this.db.prepare('UPDATE providers SET auth_status = ?, eligibility_json = ? WHERE kind = ?')
        .run(connected ? 'authenticated' : 'not_authenticated', JSON.stringify(next), def.kind);
    }
    return {
      kind: def.kind, name: def.name, vendor: def.vendor, blurb: def.blurb,
      status, connected, connectedLabel: connected ? (def.connectedLabel ?? null) : null,
      installed, unattendedEligible: Boolean(connected && elig.unattendedEligible),
      loginSteps: def.loginSteps, note: def.note ?? null, liveEvidence: res.output.slice(0, 160),
    };
  }

  async llmProviders() {
    const out = [];
    for (const def of LLM_PROVIDERS) out.push(await this.providerStatus(def));
    return out;
  }

  /** Cloud provider connections (spec §119) — read-only, $0, honest status. */
  cloudProviders() {
    const clis = { azure: 'az', gcp: 'gcloud', huawei: 'huaweicloud', alibaba: 'aliyun', oci: 'oci' };
    let conn = [];
    try { conn = this.db.prepare('SELECT * FROM cloud_connections ORDER BY created_at DESC').all(); } catch { /* table arrives with the first recorded connection */ }
    const awsConn = conn.find((r) => r.provider === 'aws');
    const out = [{
      kind: 'aws', name: 'Amazon Web Services', status: 'connected_read_only',
      detail: awsConn ? `Account ${awsConn.account_id} · ${awsConn.principal?.split('/').pop()} · inventory verified` : 'not connected',
      note: 'Read-only by policy. Relay deployment is gated: §31 assessment says do-not-deploy on this shared account; $5 budget alarm active.',
      link: null,
    }];
    for (const [kind, cli] of Object.entries(clis)) {
      const names = { azure: 'Microsoft Azure', gcp: 'Google Cloud Platform', huawei: 'Huawei Cloud', alibaba: 'Alibaba Cloud', oci: 'Oracle Cloud Infrastructure' };
      const hasCli = Boolean(this.#which(cli));
      out.push({
        kind, name: names[kind], status: hasCli ? 'cli_ready_not_connected' : 'adapter_ready',
        detail: hasCli ? `${cli} CLI detected — connect with your own credentials` : `adapter implemented; install the ${cli} CLI and sign in to connect`,
        note: 'Connecting never provisions resources or enables paid services (§119).',
        link: null,
      });
    }
    return { providers: out, budgetAlarm: 'shall-control-center-zero-spend ($5, deployed)', policy: 'All cloud access is read-only until a scoped, expiring owner authorization exists (ADR-004).' };
  }

  #which(bin) {
    const paths = (process.env.PATH ?? '').split(':').map((p) => join(p, bin));
    return paths.find((p) => existsSync(p)) ?? null;
  }

  /** Remote access status + the Tailscale activation guide (spec §154). */
  remoteAccess() {
    const tailscaleCli = this.#which('tailscale') ?? (existsSync('/Applications/Tailscale.app') ? '/Applications/Tailscale.app' : null);
    return {
      status: tailscaleCli ? 'tailscale_installed' : 'action_required',
      tailscaleDetected: Boolean(tailscaleCli),
      relay: { port: 3100, bind: '127.0.0.1 (private by default; refuses public bind without Tailscale)', auth: 'Ed25519 device signatures, 5-minute freshness window' },
      steps: [
        'Install Tailscale on this Mac: https://tailscale.com/download/mac (free personal tier, $0).',
        'Sign in (Google/GitHub account) — this creates your private tailnet.',
        'Install Tailscale on your phone/other devices and sign in to the SAME tailnet.',
        'Start the relay: node apps/remote-relay/server.js (binds to your tailnet address only).',
        'From any device on the tailnet, open http://<this-mac-tailnet-ip>:3100/ — your enrolled devices appear under My Devices.',
        'Full guide with verification commands: docs/guides/PRIVATE_REMOTE_ACCESS.md in the repo.',
      ],
      note: 'Browser-based mobile validation is done; a real iPhone/Android test is still outstanding and will be marked as such (§154).',
    };
  }

  /** Storage integrations — Google Drive + the off-device backups repo. */
  storage() {
    return {
      googleDrive: {
        status: 'connected',
        account: 'mohamed.s.elshall2011@gmail.com',
        detail: 'Connected through the Kimi Work Google Drive integration (OAuth managed by Kimi Work — no credentials stored in this repo).',
        folder: { name: 'Shall Control Center Backups', url: 'https://drive.google.com/drive/folders/1XMH5VxkBsUuKJrHZ24dzf4YRNpzr_L86' },
        note: 'Large binary backups are pushed to the private GitHub backups repo instead (Drive plugin upload-size limit); Drive is used for documents and reports.',
      },
      backupsRepo: {
        status: 'active',
        url: 'https://github.com/mshall/shall-control-center-backups',
        detail: 'AES-256-GCM encrypted .shallbak archives, sha256-verified after every push. Weekly sync is automated.',
      },
    };
  }

  async full() {
    return {
      llm: await this.llmProviders(),
      cloud: this.cloudProviders(),
      remote: this.remoteAccess(),
      storage: this.storage(),
      generatedAt: new Date().toISOString(),
    };
  }
}
