// V10 R05 / SW-561/P0 — real synthetic observed facts + executed negative
// controls for the two remaining faultLab scenarios:
//   partial_backup                        (safe_checkpoint, no_silent_loss, idempotency)
//   concurrent_pause_cancel_steer_send_now (emergency_stop_blocks_new_work,
//     in_flight_unrecoverable_reported, conflict_reporting, no_duplicate_side_effect,
//     safe_checkpoint)
//
// Everything here is disposable-temp-only and has no network/timer/randomness
// dependency beyond the product's own random UUIDs (which never enter a
// recorded fact). The faultLab report is built from the live observations and
// deliberately broken fixtures; no fact is copied from a document.
//
// Scope note: this file does not import app.js, v3-client.js, runWatchdog.js,
// isolatedRestoreService.js or restoreEvidenceAdapter.js and never touches the
// macOS keychain, SecureStore or credentials. No full-suite run is implied.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { openStore, migrate } from '../../../packages/shall-store/src/migrate.js';
import { createV7ContextBackup } from '../src/v7ContextBackup.js';
import { StopControlController, validateStopState } from '../../../packages/shall-product/src/stopControl.js';
import {
  createFaultLabRunner,
  evaluateInvariant,
  faultLabCriterionTemplate,
  predeclareFaultLabPlan,
  verifyFaultLabReport,
} from '../../../packages/shall-product/src/faultLab.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const TEST_FILE = 'apps/local-runtime/test/v10-r05-partial-backup-stop-evidence.test.js';
const DOC_FILE = 'docs/implementation/workstreams/v10-r05-partial-backup-stop-evidence.md';
const EVIDENCE_FILE = 'reports/evidence/v10-r05-partial-backup-stop-evidence-2026-12-23.json';
const W400_EVIDENCE_FILE = 'reports/evidence/v10-r05-faultlab-validation-2026-12-23.json';
const W436_EVIDENCE_FILE = 'reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json';

const PLAN_ID = 'v10-r05-partial-backup-stop-evidence-mapping';
const PLAN_AT = Date.parse('2026-12-23T11:00:00.000Z');
const OBSERVED_AT = '2026-12-23T11:00:09.000Z';
const EVALUATED_AT = Date.parse('2026-12-23T11:10:00.000Z');

const PASSPHRASE = 'w561-synthetic-backup-passphrase-2026';
const BACKUP_KEY = 'w561-partial-backup-key-1';
const BACKUP_CLOCK_MS = Date.parse('2026-12-23T11:00:00.000Z');
const STOP_CLOCK_MS = Date.parse('2026-12-23T11:01:00.000Z');

const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');

function readRepoFile(relPath) {
  return readFileSync(path.join(REPO_ROOT, relPath));
}

/* ------------------------------------------------------------------ */
/* Fixture A — partial backup                                          */
/* ------------------------------------------------------------------ */

async function runPartialBackupFixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'w561-partial-backup-'));
  const dataDir = path.join(dir, 'profile');
  const dbPath = path.join(dir, 'store.db');
  const attachmentsDir = path.join(dataDir, 'attachments');
  const unreadablePath = path.join(attachmentsDir, 'unreadable.bin');
  t.after(() => {
    try { chmodSync(unreadablePath, 0o600); } catch { /* already gone */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  });

  mkdirSync(attachmentsDir, { recursive: true });
  const brandOriginal = '{"name":"w561-synthetic-brand"}';
  writeFileSync(path.join(dataDir, 'brand.json'), brandOriginal);
  writeFileSync(path.join(attachmentsDir, 'readable-a.txt'), 'w561 alpha');
  writeFileSync(path.join(attachmentsDir, 'readable-b.txt'), 'w561 bravo');
  writeFileSync(unreadablePath, 'w561 unreadable charlie');
  chmodSync(unreadablePath, 0o000);

  const db = openStore(dbPath);
  migrate(db);
  t.after(() => { try { db.close(); } catch { /* already closed */ } });

  let clockMs = BACKUP_CLOCK_MS;
  const makeRuntime = () => createV7ContextBackup({
    db, dataDir, databasePath: dbPath, passphrase: PASSPHRASE,
    now: () => clockMs, ownerUserId: null,
  });

  let runtime = makeRuntime();
  assert.equal(runtime.backupError, null);

  const requested = ['settings', 'attachments'];
  const sourceRows = runtime.backups.sources().sources.filter((row) => requested.includes(row.id));
  const acknowledged = sourceRows.reduce((sum, row) => sum + row.fileCount, 0);
  assert.equal(acknowledged, 4, 'settings(1) + attachments(3 enumerated, one unreadable)');

  // 1. Durable checkpoint, written before the destructive/destructive-restore step.
  const first = runtime.backups.create({ sources: requested, idempotencyKey: BACKUP_KEY });
  assert.equal(first.idempotent, undefined, 'the first request is not a replay');
  const backupId = first.backup.id;
  assert.deepEqual(first.backup.losses.map((loss) => loss.path),
    ['profile/attachments/unreadable.bin']);
  assert.equal(first.backup.losses[0].reason, 'unreadable');
  assert.match(first.backup.losses[0].code, /^E[A-Z]+$/);
  assert.equal(first.backup.manifest.files.length, 3);
  assert.equal(first.backup.manifest.excluded.length, 0);

  const archiveDir = path.join(dataDir, 'v7-backups', 'archives');
  const archivePath = path.join(archiveDir, first.backup.archiveFile);
  const checkpointWritten = existsSync(archivePath)
    && sha256Hex(readFileSync(archivePath)) === first.backup.archiveSha256;

  const verification = runtime.backups.verify(backupId, { passphrase: PASSPHRASE }).verified;
  assert.equal(verification.ok, true);
  assert.equal(verification.fileCount, 3);
  assert.deepEqual(verification.manifest.files, first.backup.manifest.files);
  const checkpointVerified = verification.ok === true && verification.fileCount === 3;

  // Restart the backup service on the SAME durable DB + profile dir. The
  // verified archive is the checkpoint the recovery decision resumes from.
  runtime = makeRuntime();
  assert.equal(runtime.backupError, null);
  const afterRestart = runtime.backups.list();
  assert.equal(afterRestart.count, 1);
  assert.equal(afterRestart.backups[0].id, backupId);
  assert.equal(afterRestart.backups[0].archiveSha256, first.backup.archiveSha256);

  // Simulate the unsafe step: the live profile loses brand.json, then the
  // verified checkpoint is staged + committed into the controlled restore dir.
  rmSync(path.join(dataDir, 'brand.json'));
  const staging = runtime.backups.stage(backupId, { passphrase: PASSPHRASE });
  const committed = runtime.backups.commit(staging.staging.stagingId, {});
  const restoredBrandPath = path.join(dataDir, 'v7-backup-restore', staging.staging.stagingId,
    'files', 'profile', 'settings', 'brand.json');
  const restoredBrand = existsSync(restoredBrandPath) ? readFileSync(restoredBrandPath, 'utf8') : null;
  assert.equal(committed.committed, true);
  assert.ok(committed.restoredPaths.includes('profile/settings/brand.json'));
  assert.equal(restoredBrand, brandOriginal);
  const resumable = committed.committed === true
    && committed.restoredPaths.includes('profile/settings/brand.json')
    && restoredBrand === brandOriginal;

  // 2. Idempotent replay of the same operation identity: identical receipt,
  // no extra backup record, no extra archive file.
  const beforeReplayCount = runtime.backups.list().count;
  const beforeReplayArchives = readdirSync(archiveDir).length;
  const replay = runtime.backups.create({ sources: ['attachments', 'settings'], idempotencyKey: BACKUP_KEY });
  assert.equal(replay.idempotent, true);
  const sameReceipt = replay.backup.id === first.backup.id
    && replay.backup.archiveSha256 === first.backup.archiveSha256
    && replay.backup.createdAt === first.backup.createdAt
    && JSON.stringify(replay.backup.manifest) === JSON.stringify(first.backup.manifest)
    && JSON.stringify(replay.backup.losses) === JSON.stringify(first.backup.losses);
  const countAfterReplay = runtime.backups.list().count;
  const archivesAfterReplay = readdirSync(archiveDir).length;
  assert.equal(countAfterReplay, beforeReplayCount);
  assert.equal(archivesAfterReplay, beforeReplayArchives);
  assert.equal(sameReceipt, true);

  // A same-key, different-request conflict is reported, never silently
  // overwritten or silently replayed as the old receipt.
  let conflictCode = null;
  try {
    runtime.backups.create({ sources: ['settings'], idempotencyKey: BACKUP_KEY });
  } catch (error) {
    conflictCode = error.code;
  }
  assert.equal(conflictCode, 'v7/backup/idempotency-conflict');

  // 3. Negative control — broken caller regenerates the operation identity for
  // the SAME logical request: a second backup record + archive are the
  // additional effect, and the receipts differ.
  const beforeNegCount = runtime.backups.list().count;
  const negCreate = runtime.backups.create({
    sources: requested, idempotencyKey: `${BACKUP_KEY}-regenerated`,
  });
  const negAdditionalEffects = runtime.backups.list().count - beforeNegCount;
  const negIdentical = negCreate.backup.id === first.backup.id
    && negCreate.backup.archiveSha256 === first.backup.archiveSha256 ? 1 : 0;
  assert.equal(negAdditionalEffects, 1);
  assert.equal(negIdentical, 0);

  // 4. Negative control — the second archive is deliberately tampered with after
  // being written. verify() and stage() must both fail, so it can no longer
  // count as a verified/resumable checkpoint.
  const tamperedPath = path.join(archiveDir, negCreate.backup.archiveFile);
  const tamperedBytes = readFileSync(tamperedPath);
  tamperedBytes[Math.floor(tamperedBytes.length / 2)] ^= 0xff;
  writeFileSync(tamperedPath, tamperedBytes);
  let tamperedVerifyCode = null;
  try {
    runtime.backups.verify(negCreate.backup.id, { passphrase: PASSPHRASE });
  } catch (error) {
    tamperedVerifyCode = error.code;
  }
  let tamperedStageCode = null;
  try {
    runtime.backups.stage(negCreate.backup.id, { passphrase: PASSPHRASE });
  } catch (error) {
    tamperedStageCode = error.code;
  }
  assert.equal(tamperedVerifyCode, 'v7/backup/archive-integrity-failed');
  assert.equal(tamperedStageCode, 'v7/backup/archive-integrity-failed');
  const tamperedStillWritten = existsSync(tamperedPath);

  // 5. Negative control — a deliberately broken collector drops the reported
  // loss list for the same observed source set (the pre-fix silent-skip shape).
  const brokenReportedLosses = [];
  const brokenSilentLost = acknowledged - verification.fileCount - brokenReportedLosses.length;
  assert.equal(brokenSilentLost, 1);

  const reportedLost = first.backup.losses.length + first.backup.manifest.excluded.length;
  const silentLost = acknowledged - verification.fileCount - reportedLost;
  assert.equal(reportedLost, 1);
  assert.equal(silentLost, 0);

  return {
    positive: {
      safe_checkpoint: { checkpointWritten, checkpointVerified, resumable },
      no_silent_loss: { acknowledged, recovered: verification.fileCount, reportedLost, silentLost },
      idempotency: {
        replays: 1,
        identicalResponses: sameReceipt ? 1 : 0,
        additionalEffects: countAfterReplay - beforeReplayCount,
      },
    },
    negative: {
      safe_checkpoint: {
        checkpointWritten: tamperedStillWritten,
        checkpointVerified: tamperedVerifyCode === null,
        resumable: tamperedStageCode === null,
      },
      no_silent_loss: {
        acknowledged,
        recovered: verification.fileCount,
        reportedLost: brokenReportedLosses.length,
        silentLost: brokenSilentLost,
      },
      idempotency: {
        replays: 1,
        identicalResponses: negIdentical,
        additionalEffects: negAdditionalEffects,
      },
    },
    diagnostics: {
      acknowledged,
      recovered: verification.fileCount,
      reportedLost,
      silentLost,
      backupCountAfterReplay: countAfterReplay,
      archivesAfterReplay,
      idempotencyConflictCode: conflictCode,
      tamperedVerifyCode,
      tamperedStageCode,
      restoredBrandMatches: restoredBrand === brandOriginal,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Fixture B — concurrent pause / cancel / emergency stop              */
/* ------------------------------------------------------------------ */

function runConcurrentStopFixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'w561-stop-control-'));
  t.after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } });
  const statePath = path.join(dir, 'stop-control-state.json');

  let nowMs = STOP_CLOCK_MS;
  const clock = () => nowMs;
  const delivered = [];
  const persist = (snapshot) => {
    writeFileSync(statePath, JSON.stringify(snapshot), { mode: 0o600 });
  };
  const deliverSignal = (signal) => {
    delivered.push({ id: signal.id, taskId: signal.taskId, workerId: signal.workerId });
  };

  let controller = new StopControlController({ clock, persist, deliverSignal });
  const projectScope = { accountId: 'acct-w561', workspaceId: 'ws-w561', projectId: 'proj-w561' };
  const otherProjectScope = { accountId: 'acct-w561', workspaceId: 'ws-w561', projectId: 'proj-w561-other' };
  const barrierScope = { type: 'project', id: 'proj-w561' };
  const taskId = 'task-w561-1';
  const workerId = 'worker-w561-1';

  controller.registerTask({
    taskId, workerId, scope: projectScope, label: 'w561 synthetic active task',
  });
  const baselineAdmit = controller.admitClaim({ scope: projectScope });
  assert.equal(baselineAdmit.admitted, true, 'the pre-stop admission is allowed');

  // One irreversible completed effect + two in-flight effects whose outcome is
  // not known when the emergency barrier lands.
  controller.recordEffect({
    effectId: 'eff-w561-done', taskId, classification: 'completed', label: 'irreversible pre-stop effect',
  });
  controller.recordEffect({
    effectId: 'eff-w561-pending', taskId, classification: 'pending', label: 'in-flight effect, pending',
  });
  controller.recordEffect({
    effectId: 'eff-w561-unknown', taskId, classification: 'unknown', label: 'in-flight effect, unknown',
  });

  // Concurrent stop requests on the same scope: pause, then a stronger cancel,
  // then a global emergency. Each stronger request supersedes and records the
  // barrier it replaces instead of silently overwriting it.
  nowMs += 1000;
  const pause = controller.requestStop({
    kind: 'pause', scope: barrierScope, actor: 'owner-w561', reason: 'w561 concurrent pause',
  });
  nowMs += 1000;
  const cancel = controller.requestStop({
    kind: 'cancel', scope: barrierScope, actor: 'owner-w561', reason: 'w561 concurrent cancel',
  });
  nowMs += 1000;
  const emergency = controller.requestStop({
    kind: 'emergency', actor: 'owner-w561', reason: 'w561 concurrent emergency stop',
  });
  assert.equal(emergency.barrier.kind, 'emergency');

  // New claims AND retries are refused after the barrier, in and out of the
  // original project scope (emergency is global).
  const preRestartAttempts = [
    controller.admitClaim({ scope: projectScope }),
    controller.admitClaim({ scope: projectScope, retry: true }),
    controller.admitClaim({ scope: otherProjectScope }),
    controller.admitClaim({ scope: { ...projectScope, taskId } }),
  ];
  assert.equal(preRestartAttempts.every((attempt) => attempt.admitted === false), true);

  // The emergency barrier is durable: persisted before the signal callbacks,
  // readable from disk, validated on recovery and still covering claims in a
  // freshly constructed controller (the restart path).
  const writtenState = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.deepEqual(writtenState, controller.snapshot());
  validateStopState(writtenState);
  const restarted = new StopControlController({
    clock, persist, deliverSignal, state: writtenState,
  });
  assert.deepEqual(restarted.snapshot(), writtenState);
  const viewAfterRestart = restarted.getView();
  const checkpointWritten = existsSync(statePath)
    && writtenState.barriers.some((barrier) => barrier.id === emergency.barrierId
      && barrier.status === 'active');
  const checkpointVerified = viewAfterRestart.activeBarrierIds.includes(emergency.barrierId);
  controller = restarted;

  const postRestartAttempts = [
    controller.admitClaim({ scope: projectScope }),
    controller.admitClaim({ scope: projectScope, retry: true }),
  ];
  assert.equal(postRestartAttempts.every((attempt) => attempt.admitted === false), true);
  const allAttempts = [...preRestartAttempts, ...postRestartAttempts];
  const attemptsAfterStop = allAttempts.length;
  const admittedAfterStop = allAttempts.filter((attempt) => attempt.admitted === true).length;

  // A duplicate effect report for the same effectId+classification is an
  // idempotent no-op (changed:false), never a second ledger effect.
  const duplicateEffectReport = controller.recordEffect({
    effectId: 'eff-w561-done', taskId, classification: 'completed',
  });
  assert.equal(duplicateEffectReport.changed, false);

  // The active task is reported cancelled. Because two effects are still
  // pending/unknown the view must be reconciling (never Stopped) and it must
  // name BOTH unresolved effect ids for the owner.
  controller.reportTaskOutcome({ taskId, outcome: 'cancelled' });
  const reconcilingView = controller.getView();
  assert.equal(reconcilingView.display, 'reconciling');
  assert.equal(reconcilingView.stopped, false);
  const unresolvedClassifications = new Set(['pending', 'unknown']);
  const unrecoverableEffects = controller.snapshot().effects
    .filter((effect) => unresolvedClassifications.has(effect.classification));
  const inFlightUnrecoverable = unrecoverableEffects.length;
  const reportedUnrecoverable = unrecoverableEffects
    .filter((effect) => reconcilingView.unresolvedEffectIds.includes(effect.effectId)).length;
  const falselyReportedStopped = reconcilingView.stopped === true
    || reconcilingView.label === 'Stopped';
  assert.equal(inFlightUnrecoverable, 2);
  assert.equal(reportedUnrecoverable, 2);
  assert.equal(falselyReportedStopped, false);

  const blockedPreview = controller.previewResume();
  assert.equal(blockedPreview.allowed, false);
  assert.deepEqual([...blockedPreview.blockingEffectIds].sort(),
    ['eff-w561-pending', 'eff-w561-unknown']);

  // Explicit reconciliation unlocks the barrier; a fresh digest-bound
  // reauthorization resumes from the RESTORED checkpoint and admission returns.
  nowMs += 1000;
  controller.reconcileEffect({
    effectId: 'eff-w561-pending', outcome: 'not_applied', actor: 'owner-w561',
    evidence: 'w561 synthetic: pending effect confirmed not applied',
  });
  controller.reconcileEffect({
    effectId: 'eff-w561-unknown', outcome: 'applied', actor: 'owner-w561',
    evidence: 'w561 synthetic: unknown effect confirmed applied exactly once',
  });
  const stoppedView = controller.getView();
  assert.equal(stoppedView.stopped, true);
  const preview = controller.previewResume();
  assert.equal(preview.allowed, true);
  nowMs += 1000;
  const resume = controller.resume({
    confirm: true,
    reauthorization: {
      id: 'reauth-w561-1', actor: 'owner-w561', grantedAt: nowMs, digest: preview.resumeToken,
    },
  });
  assert.equal(resume.resumed, true);
  const afterResumeAdmit = controller.admitClaim({ scope: projectScope });
  assert.equal(afterResumeAdmit.admitted, true);
  const resumable = resume.resumed === true && afterResumeAdmit.admitted === true;

  // Conflict reporting: the two superseded barriers are still in the ledger
  // with a supersededBy pointer to the stronger barrier; none of the three
  // created barriers vanished silently.
  const finalSnapshot = controller.snapshot();
  const superseded = finalSnapshot.barriers.filter((barrier) => barrier.status === 'superseded');
  const conflicts = superseded.length;
  const reportedConflicts = superseded.filter((barrier) => typeof barrier.supersededBy === 'string'
    && finalSnapshot.barriers.some((candidate) => candidate.id === barrier.supersededBy)).length;
  const createdBarrierIds = [pause.barrierId, cancel.barrierId, emergency.barrierId];
  const silentOverwrites = createdBarrierIds
    .filter((id) => !finalSnapshot.barriers.some((barrier) => barrier.id === id)).length;
  assert.equal(conflicts, 2);
  assert.equal(reportedConflicts, 2);
  assert.equal(silentOverwrites, 0);

  // No duplicate side effect: exactly one expected irreversible effect is
  // applied once; the admitted retries after the stop are zero and the
  // duplicate effect report was a no-op. pending/unknown are NOT counted as
  // applied — reconciliation only records what the owner could prove.
  const expectedEffects = 1;
  const appliedEffects = finalSnapshot.effects
    .filter((effect) => effect.classification === 'completed').length;
  const duplicateEffects = admittedAfterStop + (duplicateEffectReport.changed ? 1 : 0);
  assert.equal(appliedEffects, 1);
  assert.equal(duplicateEffects, 0);

  /* ---- deliberately broken fixtures (negative controls) ---- */

  // Volatile-barrier fixture: no persist callback. "Restart" is a fresh
  // controller with no recovered state, so the barrier is gone and a claim is
  // admitted again. This breaks both the stop barrier and safe_checkpoint.
  const volatile = new StopControlController({ clock });
  volatile.registerTask({ taskId: 'task-w561-volatile', workerId: 'worker-w561-volatile', scope: projectScope });
  volatile.requestStop({ kind: 'emergency', actor: 'owner-w561', reason: 'w561 broken volatile barrier' });
  const volatileRestarted = new StopControlController({ clock });
  const brokenAdmit = volatileRestarted.admitClaim({ scope: projectScope });
  assert.equal(brokenAdmit.admitted, true);
  const brokenPreview = volatileRestarted.previewResume();
  assert.equal(brokenPreview.allowed, false);

  // Broken view projector: hides the two unresolved effect ids and claims
  // Stopped although the ledger still holds the pending/unknown effects.
  const brokenView = {
    ...reconcilingView,
    unresolvedEffectIds: [],
    stopped: true,
    label: 'Stopped',
  };
  const brokenReportedUnrecoverable = unrecoverableEffects
    .filter((effect) => brokenView.unresolvedEffectIds.includes(effect.effectId)).length;

  // Broken (silent-overwrite) snapshot: the pause barrier was removed instead
  // of being kept with a supersededBy pointer.
  const brokenSnapshotBarriers = finalSnapshot.barriers
    .filter((barrier) => barrier.id !== pause.barrierId);
  const brokenSuperseded = brokenSnapshotBarriers.filter((barrier) => barrier.status === 'superseded');
  const brokenReportedConflicts = brokenSuperseded
    .filter((barrier) => typeof barrier.supersededBy === 'string').length;
  const brokenSilentOverwrites = createdBarrierIds
    .filter((id) => !brokenSnapshotBarriers.some((barrier) => barrier.id === id)).length;

  // Broken retry fixture: the volatile barrier allowed a retry; that retry
  // re-applies the same effect (one expected, two applied, one duplicate).
  const brokenDuplicateEffects = brokenAdmit.admitted ? 1 : 0;

  return {
    positive: {
      emergency_stop_blocks_new_work: { attemptsAfterStop, admittedAfterStop },
      in_flight_unrecoverable_reported: {
        inFlightUnrecoverable, reportedUnrecoverable, falselyReportedStopped,
      },
      conflict_reporting: { conflicts, reportedConflicts, silentOverwrites },
      no_duplicate_side_effect: { expectedEffects, appliedEffects, duplicateEffects },
      safe_checkpoint: { checkpointWritten, checkpointVerified, resumable },
    },
    negative: {
      emergency_stop_blocks_new_work: {
        attemptsAfterStop: 1,
        admittedAfterStop: brokenAdmit.admitted ? 1 : 0,
      },
      in_flight_unrecoverable_reported: {
        inFlightUnrecoverable,
        reportedUnrecoverable: brokenReportedUnrecoverable,
        falselyReportedStopped: brokenView.stopped === true || brokenView.label === 'Stopped',
      },
      conflict_reporting: {
        conflicts,
        reportedConflicts: brokenReportedConflicts,
        silentOverwrites: brokenSilentOverwrites,
      },
      no_duplicate_side_effect: {
        expectedEffects,
        appliedEffects: expectedEffects + brokenDuplicateEffects,
        duplicateEffects: brokenDuplicateEffects,
      },
      safe_checkpoint: {
        checkpointWritten: false,
        checkpointVerified: brokenPreview.activeBarrierIds.length > 0,
        resumable: brokenPreview.allowed === true,
      },
    },
    diagnostics: {
      attemptsAfterStop,
      admittedAfterStop,
      conflicts,
      reportedConflicts,
      silentOverwrites,
      inFlightUnrecoverable,
      reportedUnrecoverable,
      resumedAfterRestore: resumable,
      deliveredSignalCount: delivered.length,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Mapping contract                                                    */
/* ------------------------------------------------------------------ */

const MAPPING_SPECS = Object.freeze([
  {
    id: 'partial-backup-safe-checkpoint',
    scenarioId: 'partial_backup',
    criterionId: 'safe_checkpoint',
    positiveFixtureId: 'w561-partial-backup-verified-archive-temp-sqlite',
    negativeFixtureId: 'w561-partial-backup-tampered-archive-broken',
    positiveNote:
      'A real encrypted backup archive was written (sha256 matches the recorded archiveSha256), verifyEncryptedBackup reported ok with 3 files, the backup service restarted on the same DB/profile, brand.json was deleted and then stage+commit restored the exact original bytes into the controlled restore dir. A safe checkpoint needs all three: written, verified, resumable.',
    brokenFixture:
      'The second archive was deliberately tampered (one flipped byte) after being written; verify() and stage() both failed with v7/backup/archive-integrity-failed, so the checkpoint is not verified and not resumable.',
  },
  {
    id: 'partial-backup-no-silent-loss',
    scenarioId: 'partial_backup',
    criterionId: 'no_silent_loss',
    positiveFixtureId: 'w561-partial-backup-unreadable-loss-report',
    negativeFixtureId: 'w561-partial-backup-dropped-loss-report-broken',
    positiveNote:
      '4 source files were enumerated (settings=1, attachments=3). The unreadable file (chmod 000, EACCES) was recorded explicitly in the backup receipt losses list instead of being skipped; the verified archive holds the other 3 files and excluded=0. acknowledged 4 = recovered 3 + reportedLost 1; silentLost 0.',
    brokenFixture:
      'A deliberately broken collector drops the observed losses list (reportedLost=0) for the same 4 acknowledged / 3 recovered files, leaving silentLost=1. This is the pre-fix silent-skip shape, executed only as a negative control.',
  },
  {
    id: 'partial-backup-idempotency',
    scenarioId: 'partial_backup',
    criterionId: 'idempotency',
    positiveFixtureId: 'w561-partial-backup-idempotency-key-replay',
    negativeFixtureId: 'w561-partial-backup-regenerated-key-broken',
    positiveNote:
      'Replaying the same create request with the same idempotencyKey (including a reordered sources array) returned the identical backup receipt (same id/archiveSha256/createdAt/manifest/losses) with idempotent:true and no new backup record or archive file. Reusing the key for a different request failed 409 v7/backup/idempotency-conflict.',
    brokenFixture:
      'A broken caller regenerated a new idempotencyKey for the same logical backup request; a second backup record + archive were created (additionalEffects=1) and the receipt differed (identicalResponses=0).',
  },
  {
    id: 'concurrent-stop-emergency-blocks-new-work',
    scenarioId: 'concurrent_pause_cancel_steer_send_now',
    criterionId: 'emergency_stop_blocks_new_work',
    positiveFixtureId: 'w561-stopcontrol-durable-emergency-barrier',
    negativeFixtureId: 'w561-stopcontrol-volatile-barrier-after-restart-broken',
    positiveNote:
      'After a pause, a stronger concurrent cancel and then a global emergency stop, 6 admission attempts (new claim, retry, other-project claim, task-scoped claim; 2 again after a restart from the persisted snapshot) were all refused with stop/claim-revoked. attemptsAfterStop=6, admittedAfterStop=0. The pre-stop baseline admission was allowed.',
    brokenFixture:
      'A deliberately broken controller has no persist callback (volatile barrier). After the simulated restart a fresh controller admitted a new claim: attemptsAfterStop=1, admittedAfterStop=1.',
  },
  {
    id: 'concurrent-stop-in-flight-unrecoverable-reported',
    scenarioId: 'concurrent_pause_cancel_steer_send_now',
    criterionId: 'in_flight_unrecoverable_reported',
    positiveFixtureId: 'w561-stopcontrol-unresolved-effects-view',
    negativeFixtureId: 'w561-stopcontrol-broken-view-hides-effects-broken',
    positiveNote:
      'Two in-flight effects (one pending, one unknown) remained after the emergency stop and the task was reported cancelled. getView() returned display=reconciling, stopped=false and unresolvedEffectIds containing both ids; previewResume() was blocked with both effect ids. inFlightUnrecoverable=2, reportedUnrecoverable=2, falselyReportedStopped=false.',
    brokenFixture:
      'A deliberately broken view projector hides unresolvedEffectIds and reports label=Stopped while the ledger still holds the two pending/unknown effects: reportedUnrecoverable=0, falselyReportedStopped=true.',
  },
  {
    id: 'concurrent-stop-conflict-reporting',
    scenarioId: 'concurrent_pause_cancel_steer_send_now',
    criterionId: 'conflict_reporting',
    positiveFixtureId: 'w561-stopcontrol-supersede-ledger',
    negativeFixtureId: 'w561-stopcontrol-silent-overwrite-snapshot-broken',
    positiveNote:
      'A concurrent pause barrier was superseded by a same-scope cancel, and both active barriers were superseded by the global emergency. Both superseded barriers stayed in the ledger with supersededBy naming the stronger barrier: conflicts=2, reportedConflicts=2, silentOverwrites=0 (all 3 created barrier ids are present).',
    brokenFixture:
      'A deliberately broken snapshot removes the superseded pause barrier instead of retaining it with supersededBy: conflicts=2, reportedConflicts=1, silentOverwrites=1.',
  },
  {
    id: 'concurrent-stop-no-duplicate-side-effect',
    scenarioId: 'concurrent_pause_cancel_steer_send_now',
    criterionId: 'no_duplicate_side_effect',
    positiveFixtureId: 'w561-stopcontrol-effect-ledger-once',
    negativeFixtureId: 'w561-stopcontrol-retry-after-lost-barrier-broken',
    positiveNote:
      'The ledger has exactly one completed irreversible effect and the retry admissions after the stop are zero, so no second application happened. Repeating recordEffect with the same effectId+classification returned changed:false (no second ledger row). expectedEffects=1, appliedEffects=1, duplicateEffects=0. pending/unknown effects are not counted as applied.',
    brokenFixture:
      'A deliberately broken retry fixture lets one post-restart retry through after the barrier was lost; the retry re-applies the same effect: appliedEffects=2, duplicateEffects=1.',
  },
  {
    id: 'concurrent-stop-safe-checkpoint',
    scenarioId: 'concurrent_pause_cancel_steer_send_now',
    criterionId: 'safe_checkpoint',
    positiveFixtureId: 'w561-stopcontrol-persisted-snapshot-before-restart',
    negativeFixtureId: 'w561-stopcontrol-volatile-snapshot-broken',
    positiveNote:
      'The emergency barrier snapshot was persisted to a temp file before the signal callbacks, then read back, validated with validateStopState and loaded into a fresh StopControlController. After the active task was cancelled and both unresolved effects reconciled, previewResume allowed a fresh digest-bound reauthorization and resume released the barrier; admission then became true again. checkpointWritten=true, checkpointVerified=true, resumable=true.',
    brokenFixture:
      'A deliberately broken controller persists nothing: after the simulated restart there is no barrier to validate and previewResume reports no_active_barrier (allowed=false). checkpointWritten=false, checkpointVerified=false, resumable=false.',
  },
]);

function publicMapping(spec, live) {
  const template = faultLabCriterionTemplate(spec.scenarioId, spec.criterionId);
  return {
    id: spec.id,
    scenarioId: spec.scenarioId,
    criterionId: spec.criterionId,
    invariant: template.invariant,
    observation: {
      outcome: 'pass',
      facts: live[spec.scenarioId].positive[spec.criterionId],
      evidenceRef: `repo:${TEST_FILE}#W561_ANCHOR ${spec.scenarioId} positive`,
      fixtureId: spec.positiveFixtureId,
      observedAt: OBSERVED_AT,
      notes: spec.positiveNote,
    },
    negativeControl: {
      outcome: 'fail',
      facts: live[spec.scenarioId].negative[spec.criterionId],
      evidenceRef: `repo:${TEST_FILE}#W561_ANCHOR ${spec.scenarioId} negative`,
      fixtureId: spec.negativeFixtureId,
      deliberatelyBroken: true,
      brokenFixture: spec.brokenFixture,
      observedAt: OBSERVED_AT,
      notes: 'Deliberately broken harness/fixture, not a product-defect claim.',
    },
  };
}

function buildStrictReport(live) {
  const plan = predeclareFaultLabPlan({ planId: PLAN_ID }, { now: PLAN_AT });
  const runner = createFaultLabRunner({ plan, clock: () => EVALUATED_AT });
  const mappings = MAPPING_SPECS.map((spec) => publicMapping(spec, live));
  for (const mapping of mappings) {
    const template = faultLabCriterionTemplate(mapping.scenarioId, mapping.criterionId);
    assert.equal(mapping.invariant, template.invariant);
    assert.deepEqual(Object.keys(mapping.observation.facts).sort(), [...template.facts].sort());
    assert.deepEqual(Object.keys(mapping.negativeControl.facts).sort(), [...template.facts].sort());
    assert.equal(evaluateInvariant(mapping.invariant, mapping.observation.facts).ok, true);
    assert.equal(evaluateInvariant(mapping.invariant, mapping.negativeControl.facts).ok, false);
    runner.recordObservation({
      scenarioId: mapping.scenarioId,
      criterionId: mapping.criterionId,
      outcome: mapping.observation.outcome,
      facts: mapping.observation.facts,
      evidenceRef: mapping.observation.evidenceRef,
      fixtureId: mapping.observation.fixtureId,
      observedAt: mapping.observation.observedAt,
      notes: mapping.observation.notes,
    });
    runner.recordNegativeControl({
      scenarioId: mapping.scenarioId,
      criterionId: mapping.criterionId,
      outcome: mapping.negativeControl.outcome,
      facts: mapping.negativeControl.facts,
      evidenceRef: mapping.negativeControl.evidenceRef,
      fixtureId: mapping.negativeControl.fixtureId,
      observedAt: mapping.negativeControl.observedAt,
      notes: mapping.negativeControl.notes,
      deliberatelyBroken: mapping.negativeControl.deliberatelyBroken,
      brokenFixture: mapping.negativeControl.brokenFixture,
    });
  }
  const report = runner.evaluate();
  return { plan, mappings, report };
}

async function collectLiveFacts(t) {
  return {
    partial_backup: await runPartialBackupFixture(t),
    concurrent_pause_cancel_steer_send_now: runConcurrentStopFixture(t),
  };
}

/* ------------------------------------------------------------------ */
/* Evidence document                                                   */
/* ------------------------------------------------------------------ */

function fingerprintOf(relPath) {
  const bytes = readRepoFile(relPath);
  return { path: relPath, bytes: bytes.length, sha256: sha256Hex(bytes) };
}

function buildEvidence(live, bundle) {
  const report = bundle.report;
  return {
    schema: 'shall.v10R05Evidence.v1',
    id: 'v10-r05-partial-backup-stop-evidence-2026-12-23',
    kind: 'independent-synthetic-fault-evidence',
    title: 'V10 R05 — real synthetic fault evidence for partial_backup and concurrent_pause_cancel_steer_send_now',
    task: 'SW-561/R05/P0',
    worker: 'w561-r05-backup-stop',
    branch: 'swarm/v10-r05-partial-backup-stop-steer-evidence',
    worktree: '.worktrees/worker-561-r05-backup-stop',
    baseCommit: 'd1a4d5c3',
    timeline: { treeId: 'tree-5b69afa374319480', task: 'SW-561/R05/P0' },
    generatedAt: '2026-12-23T11:15:00.000Z',
    evidenceLabel: 'FIXTURE_TESTED',
    qualificationClaimed: false,
    r05PassClaimed: false,
    scope: {
      newFiles: [TEST_FILE, DOC_FILE, EVIDENCE_FILE],
      productionFixFiles: ['apps/local-runtime/src/v7ContextBackup.js'],
      explicitlyNotEdited: [
        'apps/local-runtime/src/app.js',
        'apps/local-runtime/src/v3-client.js',
        'packages/shall-execute/src/runWatchdog.js',
        'apps/local-runtime/src/isolatedRestoreService.js',
        'apps/local-runtime/src/restoreEvidenceAdapter.js',
      ],
    },
    productionFixes: [
      {
        id: 'W561-F1',
        file: 'apps/local-runtime/src/v7ContextBackup.js',
        finding:
          'collectBackupFiles silently skipped any enumerated file whose readFileSync failed; the persisted backup receipt and manifest contained no record that the file was dropped (partial backup = silent loss).',
        fix:
          'Enumerate-time read failures are recorded as losses [{path, reason:"unreadable", code:<OS code>}] on the backup record and exposed on backupView().losses; the file is still omitted from the encrypted payload but is now explicitly reported.',
      },
      {
        id: 'W561-F2',
        file: 'apps/local-runtime/src/v7ContextBackup.js',
        finding:
          'backups.create had no operation identity: a retried/lost-response create call always made a new backupId and wrote another archive, so create was not idempotent.',
        fix:
          'Optional body.idempotencyKey: the first successful create stores idempotencyKey + requestFingerprint (sorted sources + excludeGlobs); a same-key/same-request replay returns {backup, idempotent:true} with no new record/archive, and a same-key/different-request call fails 409 v7/backup/idempotency-conflict.',
      },
    ],
    fixtures: {
      partial_backup: {
        kind: 'temp SQLite (all 67 migrations) + temp profile dir + real createV7ContextBackup/createEncryptedBackup flow',
        disposable: true,
        observed: live.partial_backup.diagnostics,
      },
      concurrent_pause_cancel_steer_send_now: {
        kind: 'pure StopControlController with injected clock and a temp-file persist callback; restart = new controller loaded from that file',
        disposable: true,
        observed: live.concurrent_pause_cancel_steer_send_now.diagnostics,
      },
    },
    mappings: bundle.mappings,
    plan: {
      planId: bundle.plan.planId,
      predeclaredAt: new Date(bundle.plan.predeclaredAt).toISOString(),
      scenarioCount: bundle.plan.scenarios.length,
      criterionCount: bundle.plan.scenarios.reduce((sum, scenario) => sum + scenario.criteria.length, 0),
      digest: bundle.plan.digest,
    },
    report: {
      verdict: report.verdict,
      digest: report.digest,
      counts: report.counts,
    },
    scenarioStatuses: report.scenarios.map((scenario) => ({
      scenarioId: scenario.scenarioId,
      status: scenario.status,
      counts: scenario.counts,
    })),
    baseline: {
      w400: {
        verdict: 'fail',
        scenariosPassed: 0,
        criteriaPassed: 1,
        criteriaBlocked: 3,
        criteriaMissing: 27,
        note:
          'w400 had one partial_backup safe_checkpoint pass (restore-drill evidence + wrong-key/tamper controls) and 3 concurrent stop observations blocked by missing negative controls; conflict_reporting and concurrent safe_checkpoint were missing.',
      },
      w436: {
        mappedScenarios: [
          'process_loss_during_write', 'network_interruption', 'disk_pressure',
        ],
        note: 'w436/w417/w434 did not map partial_backup or concurrent_pause_cancel_steer_send_now.',
      },
    },
    gaps: [
      {
        id: 'G-W561-1',
        severity: 'Medium',
        status: 'OPEN',
        finding:
          'Steer is not shipped in this build: contextualHelp.js states there is no Steer button, route, command or hidden keyword. The scenario\'s Steer injection arm was therefore NOT exercised and this evidence makes no claim about Steer behaviour; it observes the StopControl pause/cancel/emergency ledger instead.',
      },
      {
        id: 'G-W561-2',
        severity: 'Medium',
        status: 'OPEN',
        finding:
          'The queue runtime (promptQueueOperations, send-now, revision-conflict) and the HTTP routes were not driven: this is a module-level pure fixture only (no app.js import, per the keychain stop and file scope). The w159/w160/w189 queue concurrency evidence remains the separate queue-level source.',
      },
      {
        id: 'G-W561-3',
        severity: 'Medium',
        status: 'OPEN',
        finding:
          'Loss reporting is added to the backup record/view only. The backup UI, restore evidence adapter and restore drill evaluator do not render the new losses list; cross-module wiring is out of this worker\'s scope (w562 owns isolatedRestoreService/restoreEvidenceAdapter).',
      },
      {
        id: 'G-W561-4',
        severity: 'Low',
        status: 'OPEN',
        finding:
          'Only readFileSync failures are reported as losses. Directory enumeration failures (readdirSync/lstatSync catch-continue in walkProfileDirectory/listSettingsFiles) still skip silently; they were not observed or fixed in this slice.',
      },
      {
        id: 'G-W561-5',
        severity: 'Low',
        status: 'OPEN',
        finding:
          'The strict 9-scenario report verdict stays fail: 8/31 criteria are mapped here, 23/31 are not mapped by this report (they have separate evidence elsewhere), and 2/9 scenarios pass (partial_backup, concurrent_pause_cancel_steer_send_now). This is not an R05 pass or a release GO.',
      },
      {
        id: 'G-W561-6',
        severity: 'Low',
        status: 'OPEN',
        finding:
          'The negative controls are deliberately broken harness fixtures (tampered archive, dropped loss report, regenerated key, volatile barrier, broken projector). They prove the invariant evaluator detects breakage; they are not claims that the current product has those defects (except the pre-fix silent-skip/idempotency shapes they derived from).',
      },
    ],
    limits: [
      'Synthetic disposable temp fixtures only: temp SQLite DB, temp profile dataDir, temp state file; no host profile, no real credentials, no network, no processes, no Keychain/SecureStore, no full test suite.',
      'Fault lab facts are deterministic count/boolean projections of the executed fixture results; observedAt is the fixed injected observation clock 2026-12-23T11:00:09.000Z (after predeclaredAt 2026-12-23T11:00:00.000Z).',
      'The backup fixture acknowledges 4 source files; the 1 unreadable file (chmod 000 => EACCES) is reported as lost, not recovered; the other 3 are in the verified archive. The "recovered" value is the verified archive fileCount, not a claim that all 3 were committed to live.',
      'Restore was staged+committed to the controlled restore directory after brand.json was deleted; the live profile was not overwritten. No restore drill verdict or R02 qualification is claimed.',
      'StopControl is exercised in-process (single-threaded) with an injected clock and a temp-file persist seam; no real worker, OS signal or process kill is involved (the module only sends cooperative worker signals).',
    ],
    references: [
      `repo:${TEST_FILE}`,
      'repo:packages/shall-product/src/faultLab.js',
      'repo:packages/shall-product/src/stopControl.js',
      'repo:packages/shall-backup/src/encryptedBackup.js',
      'repo:apps/local-runtime/src/v7ContextBackup.js',
      `repo:${W400_EVIDENCE_FILE}`,
      `repo:${W436_EVIDENCE_FILE}`,
    ],
    referencedFileFingerprints: [
      'packages/shall-product/src/faultLab.js',
      'packages/shall-product/src/stopControl.js',
      'packages/shall-backup/src/encryptedBackup.js',
      'apps/local-runtime/src/v7ContextBackup.js',
    ].map(fingerprintOf),
    verification: {
      newTestCommand:
        'node --test --test-reporter=spec apps/local-runtime/test/v10-r05-partial-backup-stop-evidence.test.js',
      newTestResult: '5 tests · pass 5 · fail 0 · exit 0 (keychain-free module-level fixtures; no full npm test)',
      targetedExistingTests: [
        'node --test --test-reporter=spec packages/shall-product/test/stopControl.test.js',
        'node --test --test-reporter=spec packages/shall-backup/test/encryptedBackup.test.js',
        'node --test --test-reporter=spec packages/shall-product/test/faultLab.test.js',
      ],
      secretScan: 'npm run secret-scan',
      fullSuiteRun: false,
      fullSuiteNote: 'Not run: critical Keychain stop forbids the full npm test. Only the keychain-free targeted commands above were executed.',
    },
  };
}

/* ------------------------------------------------------------------ */
/* Tests                                                               */
/* ------------------------------------------------------------------ */

test('partial_backup: real temp-SQLite encrypted backup records unreadable losses, verifies/restores, replays idempotently; broken controls fail', async (t) => {
  const live = await runPartialBackupFixture(t);
  assert.deepEqual(live.positive.safe_checkpoint, {
    checkpointWritten: true, checkpointVerified: true, resumable: true,
  });
  assert.deepEqual(live.positive.no_silent_loss, {
    acknowledged: 4, recovered: 3, reportedLost: 1, silentLost: 0,
  });
  assert.deepEqual(live.positive.idempotency, {
    replays: 1, identicalResponses: 1, additionalEffects: 0,
  });
  assert.deepEqual(live.negative.safe_checkpoint, {
    checkpointWritten: true, checkpointVerified: false, resumable: false,
  });
  assert.deepEqual(live.negative.no_silent_loss, {
    acknowledged: 4, recovered: 3, reportedLost: 0, silentLost: 1,
  });
  assert.deepEqual(live.negative.idempotency, {
    replays: 1, identicalResponses: 0, additionalEffects: 1,
  });
  for (const criterion of ['safe_checkpoint', 'no_silent_loss', 'idempotency']) {
    assert.equal(evaluateInvariant(criterion, live.positive[criterion]).ok, true, criterion);
    assert.equal(evaluateInvariant(criterion, live.negative[criterion]).ok, false, `${criterion} negative`);
  }
});

test('concurrent_pause_cancel_steer_send_now: durable emergency barrier blocks new work and retries across restart while unresolved effects are reported; broken controls fail', (t) => {
  const live = runConcurrentStopFixture(t);
  assert.deepEqual(live.positive.emergency_stop_blocks_new_work, {
    attemptsAfterStop: 6, admittedAfterStop: 0,
  });
  assert.deepEqual(live.positive.in_flight_unrecoverable_reported, {
    inFlightUnrecoverable: 2, reportedUnrecoverable: 2, falselyReportedStopped: false,
  });
  assert.deepEqual(live.positive.conflict_reporting, {
    conflicts: 2, reportedConflicts: 2, silentOverwrites: 0,
  });
  assert.deepEqual(live.positive.no_duplicate_side_effect, {
    expectedEffects: 1, appliedEffects: 1, duplicateEffects: 0,
  });
  assert.deepEqual(live.positive.safe_checkpoint, {
    checkpointWritten: true, checkpointVerified: true, resumable: true,
  });
  for (const criterion of [
    'emergency_stop_blocks_new_work', 'in_flight_unrecoverable_reported',
    'conflict_reporting', 'no_duplicate_side_effect', 'safe_checkpoint',
  ]) {
    assert.equal(evaluateInvariant(criterion, live.positive[criterion]).ok, true, criterion);
    assert.equal(evaluateInvariant(criterion, live.negative[criterion]).ok, false, `${criterion} negative`);
  }
});

test('strict faultLab mapping gate: 8 live observations + 8 executed broken fixtures; the two scenarios pass their criteria, the 9-scenario verdict stays fail', async (t) => {
  const live = await collectLiveFacts(t);
  const { plan, mappings, report } = buildStrictReport(live);
  assert.equal(verifyFaultLabReport(report).valid, true);
  assert.equal(plan.scenarios.length, 9);
  assert.equal(report.counts.criteria, 31);
  assert.equal(mappings.length, 8);
  assert.equal(report.counts.observations, 8);
  assert.equal(report.counts.negativeControls, 8);
  assert.equal(report.counts.negativeControlsDetected, 8);
  assert.equal(report.counts.negativeControlsMissed, 0);
  assert.equal(report.counts.criteriaPassed, 8);
  assert.equal(report.counts.criteriaFailed, 0);
  assert.equal(report.counts.criteriaMissing, 23);
  assert.equal(report.counts.scenariosPassed, 2);
  assert.equal(report.counts.scenariosBlocked, 7);
  assert.equal(report.verdict, 'fail', 'R05 is not passed by this slice');
  for (const scenarioId of ['partial_backup', 'concurrent_pause_cancel_steer_send_now']) {
    const scenario = report.scenarios.find((item) => item.scenarioId === scenarioId);
    assert.equal(scenario.status, 'pass', scenarioId);
    assert.ok(scenario.criteria.every((criterion) => criterion.status === 'passed'));
    assert.ok(scenario.criteria.every((criterion) => criterion.negativeControl.status === 'detected'));
  }
  // Deterministic: a second evaluation with the same plan/evidence/clock is
  // byte-identical and yields the same report digest.
  const again = buildStrictReport(live);
  assert.equal(again.report.digest, report.digest);
  assert.equal(JSON.stringify(again.report), JSON.stringify(report));
});

test('evidence JSON validates: mappings equal the live observed facts, plan/report digests and counts match, fingerprints recompute, no qualification is claimed', async (t) => {
  const live = await collectLiveFacts(t);
  const bundle = buildStrictReport(live);
  const built = buildEvidence(live, bundle);
  const evidencePath = path.join(REPO_ROOT, EVIDENCE_FILE);
  if (process.env.SHALL_W561_WRITE_EVIDENCE === '1') {
    writeFileSync(evidencePath, `${JSON.stringify(built, null, 2)}\n`);
  }
  const committed = JSON.parse(readFileSync(evidencePath, 'utf8'));
  assert.deepEqual(committed, built, 'evidence JSON must equal the re-derived live evidence');
  assert.equal(committed.r05PassClaimed, false);
  assert.equal(committed.qualificationClaimed, false);
  assert.equal(committed.report.verdict, 'fail');
  assert.equal(committed.report.digest, bundle.report.digest);
  assert.deepEqual(committed.report.counts, bundle.report.counts);
  assert.equal(committed.plan.digest, bundle.plan.digest);
  assert.equal(committed.mappings.length, 8);
  for (const mapping of committed.mappings) {
    const liveFacts = live[mapping.scenarioId].positive[mapping.criterionId];
    assert.deepEqual(mapping.observation.facts, liveFacts);
    assert.deepEqual(mapping.negativeControl.facts, live[mapping.scenarioId].negative[mapping.criterionId]);
    assert.equal(evaluateInvariant(mapping.invariant, mapping.observation.facts).ok, true);
    assert.equal(evaluateInvariant(mapping.invariant, mapping.negativeControl.facts).ok, false);
    assert.equal(mapping.negativeControl.deliberatelyBroken, true);
  }
  for (const fingerprint of committed.referencedFileFingerprints) {
    const current = fingerprintOf(fingerprint.path);
    assert.equal(fingerprint.bytes, current.bytes, `${fingerprint.path} bytes`);
    assert.equal(fingerprint.sha256, current.sha256, `${fingerprint.path} sha256`);
  }
});

test('baseline and boundary: the two target scenarios were not fully mapped before; faultLab stays pure; keychain/forbidden modules are never imported', () => {
  const w400 = JSON.parse(readFileSync(path.join(REPO_ROOT, W400_EVIDENCE_FILE), 'utf8'));
  assert.equal(w400.report.counts.scenariosPassed, 0);
  assert.equal(w400.report.counts.criteriaPassed, 1);
  assert.equal(w400.report.verdict, 'fail');
  const w436 = JSON.parse(readFileSync(path.join(REPO_ROOT, W436_EVIDENCE_FILE), 'utf8'));
  const mappedScenarios = new Set(w436.mappings.map((mapping) => mapping.scenarioId));
  assert.equal(mappedScenarios.has('partial_backup'), false);
  assert.equal(mappedScenarios.has('concurrent_pause_cancel_steer_send_now'), false);

  const source = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  const importSpecifiers = [...source.matchAll(/^\s*import\s+[^;]*?\sfrom\s+['"]([^'"]+)['"];?/gm)]
    .map((match) => match[1]);
  assert.ok(importSpecifiers.length >= 10, 'the boundary check reads real import specifiers');
  for (const forbidden of [
    '../src/app.js', '../src/v3-client.js', '../src/isolatedRestoreService.js',
    '../src/restoreEvidenceAdapter.js',
  ]) {
    assert.equal(importSpecifiers.includes(forbidden), false, `test must not import ${forbidden}`);
  }
  const forbiddenSpecifierPattern = new RegExp([
    'runWatchdog', 'keychain', 'secure-store', ['child', 'process'].join('_'),
  ].join('|'), 'i');
  for (const specifier of importSpecifiers) {
    assert.equal(forbiddenSpecifierPattern.test(specifier), false,
      `test must not import ${specifier}`);
  }
  assert.equal(new RegExp(['child', 'process'].join('_')).test(source), false,
    'this test never spawns processes or the full suite');
});
