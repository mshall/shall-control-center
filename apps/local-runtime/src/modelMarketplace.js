// V6.5 — Settings → Models: local installed-model management + curated install
// marketplace.
//
// Design facts (nothing here invents live state):
//   * The installed model list comes ONLY from the existing Ollama runtime seam
//     (`ollamaRuntime.health/listInstalledModels/runningModels`) or, when that
//     seam is absent, the runtime is reported as unavailable. No filesystem scan
//     pretends to know what Ollama has installed.
//   * The marketplace is a small CURATED OFFLINE allowlist. Sizes are rough
//     estimates for the default Ollama tag, not registry facts fetched live.
//     Installing is `ollama pull <allowlisted-name>` — never an arbitrary name
//     and never an hf.co path.
//   * Toggle state is the existing `models.lifecycle` column: active/qualified =
//     enabled, disabled = disabled. Detection upserts installed rows but never
//     re-enables an existing row — in particular a user's disabled choice
//     survives every auto-detect/sync.
//   * Only models currently returned by Ollama's installed list can be toggled.
//     A catalog row that is unknown, faked or merely not installed is refused.
//   * Install jobs live in the same in-memory Map as the legacy HuggingFace
//     installer, so the existing GET /api/v1/models/install/:jobId poll route
//     also reports curated installs. The spawn seam is injectable for tests.
import { spawn as nodeSpawn } from 'node:child_process';
import { statfsSync } from 'node:fs';
import { totalmem, freemem } from 'node:os';
import { randomUUID } from 'node:crypto';

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const ACTIVE_LIFECYCLES = Object.freeze(['active', 'qualified']);
const MAX_IDENTIFIER_LENGTH = 200;

// ---------------------------------------------------------------------------
// Curated offline catalog. `sizeEstimateBytes` is an approximate default-tag
// download size for the named Ollama library model, rounded from commonly
// observed Q4 builds. It is NOT fetched from the network and may drift when
// Ollama updates a tag; the UI labels every size as approximate.
// ---------------------------------------------------------------------------
function requirementFor(sizeEstimateBytes) {
  // Model weights + a generous runtime/context overhead, rounded up to 64 MiB.
  const ramBytes = Math.ceil(Math.ceil(sizeEstimateBytes * 1.35) / (64 * MIB)) * 64 * MIB;
  const diskBytes = sizeEstimateBytes + 128 * MIB; // weights + partial blobs/manifest headroom
  return Object.freeze({
    ramBytes,
    diskBytes,
    note: 'Approximate requirement estimated from the rounded download size plus runtime/disk headroom; not a benchmark or a guarantee.',
  });
}

function catalogEntry(entry) {
  const sizeEstimateBytes = entry.sizeEstimateBytes;
  return Object.freeze({
    ...entry,
    tags: Object.freeze(entry.tags),
    requirements: requirementFor(sizeEstimateBytes),
    curated: true,
    sizeEstimate: 'approximate',
  });
}

export const MODEL_MARKETPLACE_CATALOG = Object.freeze([
  catalogEntry({
    name: 'qwen2.5:0.5b', displayName: 'Qwen2.5 0.5B', kind: 'chat', params: '0.5B', license: 'Apache-2.0',
    sizeEstimateBytes: 397 * MIB,
    description: 'Very small general chat and summarisation model for low-memory machines.',
    tags: ['small', 'chat', 'fast', 'general'],
  }),
  catalogEntry({
    name: 'qwen2.5:1.5b', displayName: 'Qwen2.5 1.5B', kind: 'chat', params: '1.5B', license: 'Apache-2.0',
    sizeEstimateBytes: 986 * MIB,
    description: 'Small general assistant with stronger writing and reasoning than the 0.5B tag.',
    tags: ['small', 'chat', 'general'],
  }),
  catalogEntry({
    name: 'qwen3:0.6b', displayName: 'Qwen3 0.6B', kind: 'chat', params: '0.6B', license: 'Apache-2.0',
    sizeEstimateBytes: 523 * MIB,
    description: 'Compact Qwen3 chat model with a thinking mode; a good low-memory default.',
    tags: ['small', 'chat', 'reasoning'],
  }),
  catalogEntry({
    name: 'llama3.2:1b', displayName: 'Llama 3.2 1B', kind: 'chat', params: '1B', license: 'Llama 3.2 Community License',
    sizeEstimateBytes: 1320 * MIB,
    description: 'Meta Llama 3.2 1B instruct model for lightweight chat and extraction tasks.',
    tags: ['small', 'chat', 'general'],
  }),
  catalogEntry({
    name: 'gemma3:270m', displayName: 'Gemma 3 270M', kind: 'chat', params: '270M', license: 'Gemma Terms of Use',
    sizeEstimateBytes: 292 * MIB,
    description: 'Tiny Gemma 3 model for constrained machines and quick, short responses.',
    tags: ['tiny', 'chat', 'fast'],
  }),
  catalogEntry({
    name: 'gemma3:1b', displayName: 'Gemma 3 1B', kind: 'chat', params: '1B', license: 'Gemma Terms of Use',
    sizeEstimateBytes: 815 * MIB,
    description: 'Small Gemma 3 instruct model with a broader context window.',
    tags: ['small', 'chat', 'general'],
  }),
  catalogEntry({
    name: 'phi3:mini', displayName: 'Phi-3 Mini', kind: 'chat', params: '3.8B', license: 'MIT',
    sizeEstimateBytes: 2200 * MIB,
    description: 'Phi-3 Mini (3.8B) instruct model for reasoning, coding and summarisation.',
    tags: ['chat', 'reasoning', 'coding'],
  }),
  catalogEntry({
    name: 'deepseek-r1:1.5b', displayName: 'DeepSeek-R1 Distill 1.5B', kind: 'chat', params: '1.5B', license: 'MIT',
    sizeEstimateBytes: 1120 * MIB,
    description: 'Distilled DeepSeek-R1 reasoning model at 1.5B parameters.',
    tags: ['small', 'reasoning', 'chat'],
  }),
  catalogEntry({
    name: 'mistral:7b', displayName: 'Mistral 7B', kind: 'chat', params: '7B', license: 'Apache-2.0',
    sizeEstimateBytes: 4110 * MIB,
    description: 'Mistral 7B instruct model for higher quality local chat; needs a larger machine.',
    tags: ['large', 'chat', 'general'],
  }),
  catalogEntry({
    name: 'nomic-embed-text', displayName: 'Nomic Embed Text', kind: 'embedding', params: '137M', license: 'Apache-2.0',
    sizeEstimateBytes: 274 * MIB,
    description: 'Text embedding model for local retrieval — not a chat model.',
    tags: ['embedding', 'retrieval', 'small'],
  }),
]);

const CATALOG_BY_NAME = new Map(MODEL_MARKETPLACE_CATALOG.map((entry) => [entry.name, entry]));

export function formatModelBytes(bytes) {
  if (bytes === null || bytes === undefined || bytes === '') return null;
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return null;
  if (value >= GIB) return `${(value / GIB).toFixed(1)} GB`;
  if (value >= MIB) return `${Math.round(value / MIB)} MB`;
  return `${Math.round(value / 1024)} KB`;
}

export function isAllowlistedModelName(name) {
  return typeof name === 'string' && CATALOG_BY_NAME.has(name.trim());
}

class ModelMarketplaceError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.name = 'ModelMarketplaceError';
    this.status = status;
    this.code = code;
    Object.assign(this, extra);
  }
}

export function modelMarketplaceError(status, code, message, extra = {}) {
  return new ModelMarketplaceError(status, code, message, extra);
}

function safeRuntimeMessage(error) {
  const code = error?.code ?? '';
  if (/timeout/.test(code)) return 'The Ollama runtime did not respond in time.';
  if (/http-/.test(code)) return 'The Ollama runtime answered with an error.';
  if (/network/.test(code)) return 'The Ollama runtime endpoint could not be reached.';
  if (/invalid-response/.test(code)) return 'The Ollama runtime returned an unexpected response.';
  const message = typeof error?.message === 'string' ? error.message.trim() : '';
  return message.slice(0, 300) || 'The Ollama runtime failed.';
}

function runtimeFailureStatus(error) {
  const code = String(error?.code ?? '');
  if (/timeout/.test(code)) return 504;
  if (/http-/.test(code) || /network/.test(code) || /invalid-response/.test(code)) return 502;
  return 502;
}

function nonEmptyName(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function defaultHardwareFacts(dataDir) {
  let totalMemBytes = null;
  let freeMemBytes = null;
  let freeDiskBytes = null;
  let diskBasis = null;
  try { totalMemBytes = Number(totalmem()); } catch { /* unknown */ }
  try { freeMemBytes = Number(freemem()); } catch { /* unknown */ }
  if (!Number.isFinite(totalMemBytes) || totalMemBytes <= 0) totalMemBytes = null;
  if (!Number.isFinite(freeMemBytes) || freeMemBytes < 0) freeMemBytes = null;
  for (const root of [dataDir, process.cwd(), '/']) {
    if (!root) continue;
    try {
      const stats = statfsSync(root);
      const blocks = Number(stats?.bavail ?? stats?.bfree);
      const blockSize = Number(stats?.bsize);
      if (Number.isFinite(blocks) && blocks >= 0 && Number.isFinite(blockSize) && blockSize > 0) {
        freeDiskBytes = blocks * blockSize;
        diskBasis = 'free blocks reported by fs.statfsSync for the runtime data directory';
        break;
      }
    } catch { /* try the next root */ }
  }
  return {
    totalMemBytes,
    freeMemBytes,
    freeDiskBytes,
    basis: 'os.totalmem()/os.freemem() plus ' + (diskBasis ?? 'an unreadable free-disk probe'),
    approximate: true,
  };
}

function normalizeHardware(raw, dataDir) {
  const fallback = defaultHardwareFacts(dataDir);
  if (!raw || typeof raw !== 'object') return fallback;
  const pick = (value) => (Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null);
  return {
    totalMemBytes: pick(raw.totalMemBytes),
    freeMemBytes: pick(raw.freeMemBytes),
    freeDiskBytes: pick(raw.freeDiskBytes),
    basis: typeof raw.basis === 'string' && raw.basis ? raw.basis : fallback.basis,
    approximate: true,
  };
}

export function fitForCatalogEntry(entry, hardware) {
  const approximate = true;
  const ramBytes = entry.requirements.ramBytes;
  const diskBytes = entry.requirements.diskBytes;
  if (!hardware || !Number.isFinite(hardware.totalMemBytes) || hardware.totalMemBytes <= 0) {
    return { level: 'unknown', label: 'Hardware fit unknown', detail: 'Total memory could not be read on this machine.', approximate };
  }
  const fmt = (bytes) => formatModelBytes(bytes) ?? 'unknown';
  if (hardware.totalMemBytes < ramBytes) {
    return {
      level: 'insufficient', label: 'Unlikely to fit — not enough memory (approximate)',
      detail: `This model needs roughly ${fmt(ramBytes)} RAM; this machine reports ${fmt(hardware.totalMemBytes)} total.`, approximate,
    };
  }
  if (!Number.isFinite(hardware.freeDiskBytes)) {
    return {
      level: 'unknown', label: 'Memory may fit; free disk unknown',
      detail: `Estimated ~${fmt(ramBytes)} RAM against ${fmt(hardware.totalMemBytes)} reported; free disk space could not be read.`, approximate,
    };
  }
  if (hardware.freeDiskBytes < diskBytes) {
    return {
      level: 'insufficient', label: 'Unlikely to fit — not enough free disk (approximate)',
      detail: `Needs roughly ${fmt(diskBytes)} free disk; this machine reports ${fmt(hardware.freeDiskBytes)} free.`, approximate,
    };
  }
  if (hardware.totalMemBytes < ramBytes * 1.5 || hardware.freeDiskBytes < diskBytes * 1.5) {
    return {
      level: 'tight', label: 'May fit — tight memory or disk (approximate)',
      detail: `Estimated ~${fmt(ramBytes)} RAM / ~${fmt(diskBytes)} disk against ${fmt(hardware.totalMemBytes)} RAM and ${fmt(hardware.freeDiskBytes)} free disk. Other apps may reduce headroom.`, approximate,
    };
  }
  return {
    level: 'likely', label: 'Likely fits (approximate)',
    detail: `Estimated ~${fmt(ramBytes)} RAM / ~${fmt(diskBytes)} disk against ${fmt(hardware.totalMemBytes)} RAM and ${fmt(hardware.freeDiskBytes)} free disk; not a benchmark.`, approximate,
  };
}

export function createModelMarketplace({
  db,
  ollamaRuntime = null,
  installJobs = new Map(),
  spawnImpl = nodeSpawn,
  ollamaBin = 'ollama',
  ollamaEnv = process.env,
  hardwareFacts = null,
  dataDir = process.cwd(),
  now = () => new Date(),
  generateId = () => randomUUID().slice(0, 8),
} = {}) {
  if (!db) throw new Error('createModelMarketplace requires a database handle');

  const nowIso = () => {
    try { const value = now(); return (value instanceof Date ? value : new Date(value)).toISOString(); }
    catch { return new Date().toISOString(); }
  };

  function catalogRows() {
    return db.prepare("SELECT id, identifier, lifecycle FROM models WHERE source = 'ollama' ORDER BY identifier").all();
  }

  // Upsert installed names into the canonical models table. Existing rows are
  // NEVER rewritten: active/qualified stay, and a user's explicit `disabled`
  // (plus every other lifecycle) is preserved across auto-detect and sync.
  function upsertInstalled(names) {
    const select = db.prepare("SELECT id, lifecycle FROM models WHERE source = 'ollama' AND identifier = ?");
    const insert = db.prepare("INSERT INTO models (id, source, identifier, publisher, lifecycle) VALUES (?, 'ollama', ?, 'local', 'active')");
    let inserted = 0; let updated = 0;
    for (const rawName of names) {
      const ident = nonEmptyName(rawName);
      if (!ident) continue;
      const existing = select.get(ident);
      if (existing) { updated += 1; continue; }
      insert.run(`m_${generateId()}`, ident);
      inserted += 1;
    }
    return { inserted, updated };
  }

  async function probeRuntime() {
    const checkedAt = nowIso();
    if (!ollamaRuntime) {
      return {
        runtime: {
          ok: false, runtimeStatus: 'unavailable', version: null, endpoint: null,
          modelsCount: null, checkedAt,
          error: { code: 'runtime/unavailable', message: 'Ollama runtime endpoint is not configured or is not loopback-only.' },
        },
        installedModels: [], runningModels: [],
      };
    }
    let health = null;
    try { health = await ollamaRuntime.health(); }
    catch (error) {
      return {
        runtime: {
          ok: false, runtimeStatus: 'unreachable', version: null, endpoint: ollamaRuntime.endpoint ?? null,
          modelsCount: null, checkedAt,
          error: { code: error?.code ?? 'runtime/error', message: safeRuntimeMessage(error) },
        },
        installedModels: [], runningModels: [],
      };
    }
    if (!health || health.ok !== true) {
      return {
        runtime: {
          ok: false,
          runtimeStatus: health?.runtimeStatus ?? 'unreachable',
          version: health?.version ?? null,
          endpoint: ollamaRuntime.endpoint ?? null,
          modelsCount: health?.modelsCount ?? null,
          checkedAt: health?.checkedAt ?? checkedAt,
          error: {
            code: health?.error?.code ?? 'runtime/unreachable',
            message: health?.error?.message ? safeRuntimeMessage(health.error) : 'Ollama runtime is unreachable.',
          },
        },
        installedModels: [], runningModels: [],
      };
    }
    try {
      const installed = await ollamaRuntime.listInstalledModels();
      let running = [];
      try { running = ollamaRuntime.runningModels ? await ollamaRuntime.runningModels() : []; } catch { running = []; }
      return {
        runtime: {
          ok: true,
          runtimeStatus: health.runtimeStatus ?? 'running',
          version: health.version ?? null,
          endpoint: ollamaRuntime.endpoint ?? null,
          modelsCount: Array.isArray(installed) ? installed.length : (health.modelsCount ?? null),
          checkedAt: health.checkedAt ?? checkedAt,
        },
        installedModels: Array.isArray(installed) ? installed : [],
        runningModels: Array.isArray(running) ? running : [],
      };
    } catch (error) {
      return {
        runtime: {
          ok: false, runtimeStatus: 'degraded', version: health.version ?? null,
          endpoint: ollamaRuntime.endpoint ?? null, modelsCount: null, checkedAt,
          error: { code: error?.code ?? 'runtime/error', message: safeRuntimeMessage(error) },
        },
        installedModels: [], runningModels: [],
      };
    }
  }

  function installedViewFrom(installedModels, runningModels, rows) {
    const rowsByName = new Map(rows.map((row) => [row.identifier, row]));
    const runningNames = new Set(runningModels.map((item) => nonEmptyName(item?.name)).filter(Boolean));
    const seen = new Set();
    const out = [];
    for (const model of installedModels) {
      const name = nonEmptyName(model?.name);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const row = rowsByName.get(name) ?? null;
      const lifecycle = row?.lifecycle ?? null;
      const enabled = ACTIVE_LIFECYCLES.includes(lifecycle);
      out.push({
        id: row?.id ?? null,
        name,
        lifecycle,
        enabled,
        disabled: lifecycle === 'disabled',
        toggleable: Boolean(row) && (enabled || lifecycle === 'disabled'),
        running: runningNames.has(name),
        sizeBytes: Number.isFinite(Number(model?.sizeBytes)) ? Number(model.sizeBytes) : null,
        sizeLabel: formatModelBytes(model?.sizeBytes),
        quantization: model?.quantization ?? model?.details?.quantization ?? null,
        digest: model?.digest ?? null,
        modifiedAt: model?.modifiedAt ?? null,
        family: model?.details?.family ?? null,
        parameterSize: model?.details?.parameterSize ?? null,
      });
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  function jobsForMarketplace() {
    const jobs = [...installJobs.values()].filter((job) => job && job.source === 'marketplace');
    jobs.sort((a, b) => String(b.startedAt ?? '').localeCompare(String(a.startedAt ?? '')));
    return jobs.slice(0, 20).map((job) => ({
      jobId: job.id, name: job.name, status: job.status, percent: job.percent ?? 0,
      error: job.error ?? null, startedAt: job.startedAt ?? null, finishedAt: job.finishedAt ?? null,
      command: job.command ?? null,
    }));
  }

  async function getSettingsView() {
    const probe = await probeRuntime();
    const live = probe.runtime.ok;
    if (live) upsertInstalled(probe.installedModels.map((model) => model?.name));
    const rows = catalogRows();
    const byName = new Map(rows.map((row) => [row.identifier, row]));
    const installed = live ? installedViewFrom(probe.installedModels, probe.runningModels, rows) : [];
    const installedByName = new Map(installed.map((model) => [model.name, model]));
    const hardware = normalizeHardware(typeof hardwareFacts === 'function' ? await hardwareFacts() : hardwareFacts, dataDir);
    const runningJobsByModel = new Map();
    for (const job of installJobs.values()) {
      if (job?.source === 'marketplace' && job.status === 'running' && job.name) runningJobsByModel.set(job.name, job.id);
    }
    const marketplace = MODEL_MARKETPLACE_CATALOG.map((entry) => {
      const liveInstalled = installedByName.get(entry.name) ?? null;
      const catalogRow = byName.get(entry.name) ?? null;
      return {
        name: entry.name,
        displayName: entry.displayName,
        kind: entry.kind,
        params: entry.params,
        license: entry.license,
        description: entry.description,
        tags: [...entry.tags],
        sizeEstimateBytes: entry.sizeEstimateBytes,
        sizeLabel: formatModelBytes(entry.sizeEstimateBytes),
        sizeEstimate: entry.sizeEstimate,
        requirements: {
          ramBytes: entry.requirements.ramBytes,
          diskBytes: entry.requirements.diskBytes,
          ramLabel: formatModelBytes(entry.requirements.ramBytes),
          diskLabel: formatModelBytes(entry.requirements.diskBytes),
          note: entry.requirements.note,
        },
        curated: true,
        installed: Boolean(liveInstalled),
        // When the runtime is offline we may still know the last catalogued
        // lifecycle, but it is explicitly unverified and never presented as installed.
        catalogLifecycle: catalogRow?.lifecycle ?? null,
        enabled: liveInstalled ? liveInstalled.enabled : false,
        running: liveInstalled ? liveInstalled.running : false,
        lifecycle: liveInstalled ? liveInstalled.lifecycle : (live ? null : (catalogRow?.lifecycle ?? null)),
        installState: runningJobsByModel.has(entry.name) ? 'running' : 'idle',
        jobId: runningJobsByModel.get(entry.name) ?? null,
        fit: fitForCatalogEntry(entry, hardware),
      };
    });
    return {
      runtime: probe.runtime,
      // Always an array so callers never have to special-case the offline
      // state; `installedVerified` says whether the runtime actually answered.
      installed: live ? installed : [],
      installedVerified: live,
      marketplace,
      hardware,
      jobs: jobsForMarketplace(),
      catalog: {
        curated: true, offline: true, count: MODEL_MARKETPLACE_CATALOG.length,
        source: 'Curated offline allowlist (no live registry lookup)',
        sizeEstimatesApproximate: true,
        note: 'Model names come from the Ollama library naming convention. Sizes and hardware fit are rough estimates, not live registry metadata or benchmarks.',
      },
      checkedAt: probe.runtime.checkedAt ?? nowIso(),
    };
  }

  // Legacy POST /api/v1/models/sync-local + Settings "Refresh / Auto-detect".
  // Response shape kept byte-compatible for existing callers: synced/inserted/
  // updated/models/at. `models` lists the enabled (active/qualified) rows only.
  async function syncInstalled() {
    if (!ollamaRuntime) {
      throw modelMarketplaceError(503, 'runtime/unavailable', 'Ollama runtime endpoint is not configured or is not loopback-only.');
    }
    const installed = await ollamaRuntime.listInstalledModels();
    const list = Array.isArray(installed) ? installed : [];
    const { inserted, updated } = upsertInstalled(list.map((model) => model?.name));
    const at = nowIso();
    const models = db.prepare("SELECT id, identifier, lifecycle FROM models WHERE source = 'ollama' AND lifecycle IN ('active','qualified') ORDER BY identifier").all();
    return { synced: list.length, inserted, updated, models, at };
  }

  async function toggleInstalled(rawName) {
    const name = nonEmptyName(rawName);
    if (!name) throw modelMarketplaceError(400, 'models/invalid-name', 'model name is required');
    if (name.length > MAX_IDENTIFIER_LENGTH || !/^[A-Za-z0-9_.:\/-]+$/.test(name)) {
      throw modelMarketplaceError(400, 'models/invalid-name', 'model name contains unsupported characters');
    }
    const row = db.prepare("SELECT id, identifier, lifecycle FROM models WHERE source = 'ollama' AND identifier = ?").get(name);
    if (!row) throw modelMarketplaceError(404, 'models/not-found', 'This model is not in the local catalog. Detect installed models first.');
    if (!ollamaRuntime) {
      throw modelMarketplaceError(503, 'runtime/unavailable', 'Ollama runtime endpoint is not configured or is not loopback-only.');
    }
    let installed;
    try { installed = await ollamaRuntime.listInstalledModels(); }
    catch (error) {
      throw modelMarketplaceError(runtimeFailureStatus(error), error?.code ?? 'runtime/error', safeRuntimeMessage(error));
    }
    const names = new Set((Array.isArray(installed) ? installed : []).map((model) => nonEmptyName(model?.name)).filter(Boolean));
    if (!names.has(name)) {
      throw modelMarketplaceError(409, 'models/not-installed', 'Only models currently installed in Ollama can be enabled or disabled.');
    }
    let nextLifecycle;
    if (row.lifecycle === 'disabled') nextLifecycle = 'active';
    else if (ACTIVE_LIFECYCLES.includes(row.lifecycle)) nextLifecycle = 'disabled';
    else throw modelMarketplaceError(409, 'models/lifecycle-not-toggleable', `This model's lifecycle state (${row.lifecycle}) cannot be toggled here.`);
    db.prepare("UPDATE models SET lifecycle = ? WHERE id = ? AND source = 'ollama'").run(nextLifecycle, row.id);
    return {
      ok: true, id: row.id, name, lifecycle: nextLifecycle,
      enabled: nextLifecycle !== 'disabled', disabled: nextLifecycle === 'disabled',
    };
  }

  function installError(message, extra = {}) {
    return modelMarketplaceError(400, 'models/install-failed', message, extra);
  }

  function installModel(rawName) {
    const name = nonEmptyName(rawName);
    const entry = CATALOG_BY_NAME.get(name);
    if (!entry) {
      throw modelMarketplaceError(400, 'models/not-allowlisted',
        'Only models in the curated marketplace allowlist can be installed here.');
    }
    for (const existing of installJobs.values()) {
      if (existing && existing.status === 'running' && (existing.name === name || existing.identifier === name)) {
        throw modelMarketplaceError(409, 'models/install-running',
          'An install is already running for this model.', { jobId: existing.id });
      }
    }
    if (typeof spawnImpl !== 'function') throw installError('The model installer is not available in this runtime.');
    const id = `inst_${generateId()}`;
    const job = {
      id, jobId: id, name, identifier: name, source: 'marketplace', allowlisted: true,
      command: `ollama pull ${name}`, status: 'running', percent: 0, tail: '',
      startedAt: nowIso(), finishedAt: null, error: null,
    };
    installJobs.set(id, job);
    let child;
    try {
      child = spawnImpl(ollamaBin, ['pull', name], { stdio: ['ignore', 'pipe', 'pipe'], env: ollamaEnv });
    } catch {
      job.status = 'failed';
      job.error = 'The Ollama installer could not be started.';
      job.finishedAt = nowIso();
      return job;
    }
    if (!child || typeof child !== 'object') {
      job.status = 'failed';
      job.error = 'The Ollama installer could not be started.';
      job.finishedAt = nowIso();
      return job;
    }
    const onData = (chunk) => {
      let text = '';
      try { text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk ?? ''); } catch { return; }
      job.tail = (job.tail + text).replace(/\u0000/g, '').slice(-400);
      const matches = [...text.matchAll(/(\d{1,3})%/g)];
      if (matches.length) {
        const percent = Number.parseInt(matches[matches.length - 1][1], 10);
        if (Number.isFinite(percent)) job.percent = Math.max(job.percent, Math.min(100, percent));
      }
    };
    try { child.stdout?.on?.('data', onData); } catch { /* best effort */ }
    try { child.stderr?.on?.('data', onData); } catch { /* best effort */ }
    const settleFailed = (message) => {
      if (job.status !== 'running') return;
      job.status = 'failed';
      job.error = message;
      job.finishedAt = nowIso();
    };
    try {
      child.once?.('error', () => settleFailed('The Ollama installer could not be started.'));
      child.once?.('close', (code) => {
        if (job.status !== 'running') return;
        if (code === 0) { job.status = 'done'; job.percent = 100; job.error = null; }
        else settleFailed(`Ollama pull failed${Number.isInteger(code) ? ` (exit ${code})` : ''}. Check the Ollama runtime and try again.`);
        job.finishedAt = nowIso();
      });
    } catch { /* if the seam has no events the job stays running for the caller to poll */ }
    return job;
  }

  return {
    getSettingsView,
    syncInstalled,
    toggleInstalled,
    installModel,
    probeRuntime,
    // Exposed for tests/diagnostics only.
    _upsertInstalled: upsertInstalled,
    catalogRows,
  };
}

export { ModelMarketplaceError };
