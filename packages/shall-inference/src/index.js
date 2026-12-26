// Local inference management (spec §49–54, §64).
// Ollama runs on localhost only — endpoints are never exposed publicly (spec §51).

export * from './runtimeManagement.js';
export * from './localUsage.js'; // W872 — provider-returned local Ollama token usage extraction + capture-aware adapters

export class OllamaClient {
  constructor({ baseUrl = 'http://127.0.0.1:11434', fetchImpl = fetch } = {}) {
    if (!/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])/.test(baseUrl)) {
      throw new Error('Ollama endpoint must be localhost — remote inference endpoints are not permitted (spec §51)');
    }
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.fetch = fetchImpl;
  }

  async #json(path, opts) {
    const res = await this.fetch(this.baseUrl + path, opts);
    if (!res.ok) throw new Error(`ollama ${path} → HTTP ${res.status}`);
    return res.json();
  }

  list() { return this.#json('/api/tags'); }                    // installed models
  ps() { return this.#json('/api/ps'); }                        // loaded (resident) models
  show(name) { return this.#json('/api/show', { method: 'POST', body: JSON.stringify({ name }) }); }

  async *pull(name) {
    const res = await this.fetch(this.baseUrl + '/api/pull', { method: 'POST', body: JSON.stringify({ name }) });
    if (!res.ok) throw new Error(`ollama pull → HTTP ${res.status}`);
    const decoder = new TextDecoder();
    let buf = '';
    for await (const chunk of res.body) {
      buf += decoder.decode(chunk, { stream: true });
      const lines = buf.split('\n'); buf = lines.pop();
      for (const line of lines) if (line.trim()) yield JSON.parse(line);
    }
    if (buf.trim()) yield JSON.parse(buf);
  }

  async generate({ model, prompt, options = {} }) {
    return this.#json('/api/generate', { method: 'POST', body: JSON.stringify({ model, prompt, stream: false, options }) });
  }

  async unload(model) {
    // keep_alive 0 requests immediate unload (spec §53: load on demand, don't keep resident)
    return this.#json('/api/generate', { method: 'POST', body: JSON.stringify({ model, keep_alive: 0 }) });
  }
}

// --- Model catalog: registry + lifecycle, provenance required (spec §59, §68) ---
export const LIFECYCLE = ['discovered','under_evaluation','installing','configuring','benchmarking','qualified','active','restricted','draining','disabled','deprecated','retired','failed'];

export class ModelCatalog {
  constructor(db) {
    if (!db) throw new Error('ModelCatalog requires a store handle');
    this.db = db;
  }

  register({ source, identifier, publisher = null, family = null, license = null, commercialEligible = null, provenance = {} }) {
    if (!source || !identifier) throw new Error('source and identifier are required');
    if (!provenance.officialUrl) throw new Error('provenance.officialUrl is required — never register models without verifiable provenance (spec §59)');
    const id = `m_${crypto.randomUUID().slice(0, 8)}`;
    this.db.prepare(
      `INSERT INTO models (id, source, identifier, publisher, family, license, commercial_eligible, provenance_json)
       VALUES (?,?,?,?,?,?,?,?)
       ON CONFLICT (source, identifier) DO UPDATE SET publisher = excluded.publisher, license = excluded.license,
         commercial_eligible = excluded.commercial_eligible, provenance_json = excluded.provenance_json`
    ).run(id, source, identifier, publisher, family, license, commercialEligible === null ? null : (commercialEligible ? 1 : 0), JSON.stringify(provenance));
    return this.db.prepare('SELECT * FROM models WHERE source = ? AND identifier = ?').get(source, identifier);
  }

  setLifecycle(modelId, next) {
    if (!LIFECYCLE.includes(next)) throw new Error(`unknown lifecycle state ${next}`);
    this.db.prepare('UPDATE models SET lifecycle = ? WHERE id = ?').run(next, modelId);
  }

  recordInstallation({ modelId, deviceId, engine, diskBytes = null }) {
    this.db.prepare(
      `INSERT INTO model_installations (model_id, device_id, engine, disk_bytes, state)
       VALUES (?,?,?,?,'installed')
       ON CONFLICT (model_id, device_id, engine) DO UPDATE SET state = 'installed', disk_bytes = excluded.disk_bytes`
    ).run(modelId, deviceId, engine, diskBytes);
  }

  list(filter = {}) {
    let sql = 'SELECT * FROM models';
    const args = [];
    if (filter.lifecycle) { sql += ' WHERE lifecycle = ?'; args.push(filter.lifecycle); }
    return this.db.prepare(sql + ' ORDER BY discovered_at DESC').all(...args);
  }
}

// --- Hardware compatibility (spec §64): weights + context cache + runtime overhead
// vs the device's real resources. Download size alone is never the metric. ---
export const FIT = {
  EXCELLENT: 'excellent_fit',
  SUITABLE: 'suitable',
  SUITABLE_QUANTIZED: 'suitable_with_optimized_quantization',
  REDUCED_CONCURRENCY: 'suitable_with_reduced_concurrency',
  EXCLUSIVE: 'heavyweight_exclusive_execution',
  INSUFFICIENT_MEMORY: 'insufficient_memory',
  INSUFFICIENT_STORAGE: 'insufficient_storage',
  UNSUPPORTED: 'unsupported',
  NEEDS_BENCHMARK: 'requires_benchmarking',
};

// Rule of thumb for Apple Silicon unified memory: KV cache + runtime ≈ 25% of weights,
// and the OS + dev tools reserve `reservedBytes` (default 16 GiB on a 64 GiB machine).
export function assessHardwareFit({ weightsBytes, contextTokens = 32768, device }) {
  const { totalMemBytes, freeDiskBytes, reservedBytes = 16 * 2 ** 30 } = device;
  if (!weightsBytes || weightsBytes <= 0) return { fit: FIT.NEEDS_BENCHMARK, reason: 'unknown weights size' };
  if (freeDiskBytes !== undefined && weightsBytes > freeDiskBytes * 0.5) {
    return { fit: FIT.INSUFFICIENT_STORAGE, reason: `weights ${(weightsBytes / 2 ** 30).toFixed(1)} GiB vs ${(freeDiskBytes / 2 ** 30).toFixed(0)} GiB free disk` };
  }
  const contextOverhead = Math.min(0.25, contextTokens / 131072 * 0.25); // larger context ⇒ more KV cache
  const required = weightsBytes * (1 + contextOverhead) * 1.1; // +10% runtime overhead
  const available = totalMemBytes - reservedBytes;
  const ratio = required / available;
  if (ratio > 1) return { fit: FIT.INSUFFICIENT_MEMORY, reason: `needs ~${(required / 2 ** 30).toFixed(1)} GiB, only ${(available / 2 ** 30).toFixed(1)} GiB available` };
  if (ratio > 0.85) return { fit: FIT.EXCLUSIVE, reason: 'runs only with exclusive memory: unload other models, pause competing inference' };
  if (ratio > 0.65) return { fit: FIT.REDUCED_CONCURRENCY, reason: 'viable with reduced concurrency (single inference session)' };
  if (ratio > 0.4) return { fit: FIT.SUITABLE, reason: 'comfortable for daily use alongside one companion model' };
  return { fit: FIT.EXCELLENT, reason: 'ample headroom for concurrency and larger context' };
}
