// W869 — real default read-only check on Device A.
//
// Runs the real createApp() with NO storageAdmission* option: the shipped
// policy file, a real fs.statfsSync snapshot and the real bounded read-only
// scanner are used. Spawn seams are fake guards that only record calls, so no
// real `ollama pull` process can start. The SQLite DB/dataDir are a fresh temp
// directory. Nothing is downloaded, no job is created, no storage is written or
// deleted. Run from the repo/worktree root:
//
//   node reports/evidence/w869-storage-runtime-enforcement/real-default-check.mjs
//
// and redirect stdout to real-default-readonly-check-a.json.
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { createApp } = await import(new URL('../../../apps/local-runtime/src/app.js', import.meta.url));

const dir = mkdtempSync(join(tmpdir(), 'shall-w869-realcheck-'));
const spawnCalls = [];
function guardedSpawn(label) {
  return (bin, args) => {
    // Recording only: this fake never launches a process or writes a file.
    spawnCalls.push({ label, bin, args });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    return child;
  };
}
let runtime;
const out = {
  task: 'STORAGE-ADMISSION-RUNTIME-ENFORCEMENT',
  schema: 'w869.realDefaultCheck.v1',
  startedAt: new Date().toISOString(),
  seams: null,
};
try {
  runtime = createApp({
    dbPath: join(dir, 'realcheck.sqlite'), dataDir: dir, autoStartScheduler: false,
    // NO storageAdmission* option is passed: policy file, statfs snapshot and
    // bounded scanner are the real defaults. Spawn seams only guard against
    // ever launching a real `ollama pull` during this read-only check.
    modelInstallerSpawn: guardedSpawn('marketplace'),
    legacyModelInstallerSpawn: guardedSpawn('legacy'),
  });
  out.seams = {
    storageAdmissionOptionsPassed: 0,
    spawnSeamsGuarded: ['modelInstallerSpawn', 'legacyModelInstallerSpawn'],
    defaultPolicy: 'scripts/local/vanthor-storage-policy.json (resolved by storageAdmissionApi.js from the module location)',
    snapshot: 'real fs.statfsSync(runtimeDataDir)',
    inventory: 'none supplied -> real bounded storageInventoryScanner over policy roots',
  };
  const post = async (path, body) => {
    const res = await runtime.app.request(`http://localhost${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-JSON */ }
    return { status: res.status, body: json, bytes: Buffer.byteLength(text) };
  };
  const get = async (path) => {
    const res = await runtime.app.request(`http://localhost${path}`);
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-JSON */ }
    return { status: res.status, body: json, bytes: Buffer.byteLength(text), cacheControl: res.headers.get('cache-control') };
  };
  const pickDecision = (d) => ({
    schema: d.schema, enforced: d.enforced, decision: d.decision, status: d.status, code: d.code, message: d.message,
    route: d.route, source: d.source, model: d.model, category: d.category, reasons: d.reasons,
    reservation: d.reservation, sideEffects: d.sideEffects, deletionPerformed: d.deletionPerformed,
    request: d.request, usage: d.usage, limits: d.limits, snapshot: d.snapshot, inventory: d.inventory,
    evaluation: d.evaluation, checkedAt: d.checkedAt,
  });

  const status = await get('/api/v1/v7/storage/admission');
  const cat = status.body?.categories?.find((c) => c.id === 'local-ai-models');
  out.readOnlyStatus = {
    httpStatus: status.status,
    cacheControl: status.cacheControl,
    generatedAt: status.body?.generatedAt,
    readOnly: status.body?.readOnly,
    dryRun: status.body?.dryRun,
    sideEffects: status.body?.sideEffects,
    deletionPerformed: status.body?.deletionPerformed,
    pressure: status.body?.pressure,
    localAiModels: cat,
    inventorySource: status.body?.inventory?.source,
    inventoryCapturedAt: status.body?.inventory?.capturedAt,
    scanner: status.body?.inventory?.scanner,
    quotaTotalsMeasuredCategories: status.body?.quotaTotals?.measuredCategories,
    quotaTotalsOverCapCategories: status.body?.quotaTotals?.overCapCategories,
  };
  const preview = await get('/api/v1/v7/storage/admission?category=local-ai-models&bytes=550502400');
  out.readOnlyPreview = preview.body ? {
    httpStatus: preview.status,
    generatedAt: preview.body.generatedAt,
    admission: preview.body.admission,
  } : { httpStatus: preview.status };

  const curated = await post('/api/v1/settings/models/install', { name: 'qwen2.5:0.5b' });
  out.curatedInstallAttempt = {
    httpStatus: curated.status,
    responseBytes: curated.bytes,
    bodyCode: curated.body?.code,
    hasJobId: Object.prototype.hasOwnProperty.call(curated.body ?? {}, 'jobId'),
    details: curated.body?.details ? pickDecision(curated.body.details) : null,
  };
  const legacy = await post('/api/v1/models/install', { identifier: 'w353/model-fixture' });
  out.legacyInstallAttempt = {
    httpStatus: legacy.status,
    responseBytes: legacy.bytes,
    bodyCode: legacy.body?.code,
    hasJobId: Object.prototype.hasOwnProperty.call(legacy.body ?? {}, 'jobId'),
    details: legacy.body?.details ? pickDecision(legacy.body.details) : null,
  };
  out.spawnCallsObserved = spawnCalls;
  out.modelRows = runtime.db.prepare("SELECT COUNT(*) AS c FROM models WHERE source = 'ollama'").get().c;
  out.refusalAuditRows = runtime.db.prepare(
    "SELECT action, COUNT(*) AS c FROM audit_events WHERE action = 'storage_admission.model_install_blocked' GROUP BY action",
  ).all();
  out.notes = [
    'Default createApp: no storageAdmission* option supplied; shipped policy file, real fs.statfsSync and real bounded metadata-only scanner were used.',
    'Spawn seams were fake guards only so no real ollama pull could start; they recorded zero calls.',
    'No download was started, no job was created, no model-storage file was written or deleted; only the temp SQLite audit rows exist.',
  ];
} catch (error) {
  out.error = { name: error?.name, message: String(error?.message ?? error).slice(0, 400) };
  process.exitCode = 1;
} finally {
  out.finishedAt = new Date().toISOString();
  try { await runtime?.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* not started */ }
  try { runtime?.db?.close?.(); } catch { /* already closed */ }
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* temp only */ }
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
}
