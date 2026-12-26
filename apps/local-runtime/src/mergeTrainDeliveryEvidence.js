// W813 — governed composed-delivery evidence for the Local Merge Train.
//
// The IMM-02 lifecycle delivery evidence gate is evaluated against the
// PROSPECTIVE delivered lifecycle doc: after a merge train composes and
// fast-forwards its candidates, the lifecycle record for each merged run has a
// composed candidateSha/baseSha, delivery checks named
// `criterion:<runId>:<taskId>:<criterionId>`, and the real integrated SHA.
//
// This module holds the PURE normalization/derivation helpers used by the
// owner-only delivery-evidence route and by the provider pre-merge precheck:
//   - what criteria does a lifecycle run declare (predeclared plan)?
//   - which trusted CI suite command does the owner explicitly map to each
//     criterion, and which trusted CI command is its negative control?
//   - from the ACTUAL measured CI result (exit codes, durations, pass bits) derive
//     the criterion check results, negative-control outcomes and test versions.
//
// Hard boundary: nothing here accepts a caller-supplied "passed" boolean. The
// only caller-controlled mapping is `commandId` (an id in the trusted,
// server-owned merge-train CI config) and `criterion` identity. Every check
// result / negative-control outcome is read from the measured CI result of the
// exact composed attempt. Absence of a mapping, an unmeasured check, an exit
// code that differs from the declared expectation, or a negative control that
// did not actually fail yields a failing check / rejected gate — never a pass.

import { localCISha256 } from '../../../packages/shall-product/src/localCIEvidenceGate.js';

export const V7_MERGE_TRAIN_DELIVERY_EVIDENCE_SCHEMA = 'shall.v7Lifecycle.mergeTrain.deliveryEvidence.v1';
export const V7_MERGE_TRAIN_DELIVERY_SEAL_SCHEMA = 'shall.v7Lifecycle.mergeTrain.deliverySeal.v1';
export const V7_MERGE_TRAIN_DELIVERY_PENDING_SEAL_SCHEMA = 'shall.v7Lifecycle.mergeTrain.deliveryPendingSeal.v1';
export const V7_MERGE_TRAIN_DELIVERY_EVIDENCE_DEFAULT_TTL_MS = 30 * 60 * 1000;
export const V7_MERGE_TRAIN_DELIVERY_EVIDENCE_MAX_TTL_MS = 24 * 60 * 60 * 1000;
export const V7_MERGE_TRAIN_DELIVERY_EVIDENCE_MAX_MAPPINGS = 128;

export class MergeTrainDeliveryEvidenceError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(`${code}: ${message}`);
    this.name = 'MergeTrainDeliveryEvidenceError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

function fail(code, message, status = 400, details = {}) {
  throw new MergeTrainDeliveryEvidenceError(code, message, status, details);
}

/** The gate criterion id used by the lifecycle evidence adapter. */
export function mergeTrainCriterionGateId(taskId, criterionId) {
  return `lifecycle:${taskId}:${criterionId}`;
}

/** The delivery check name the adapter looks up for a lifecycle test criterion. */
export function mergeTrainCriterionCheckName(runId, taskId, criterionId) {
  return `criterion:${runId}:${taskId}:${criterionId}`;
}

/**
 * All acceptance criteria declared by a lifecycle run, with the exact gate ids
 * and the (optional) integration check name a test criterion needs.
 */
export function mergeTrainRunCriteria(run) {
  const out = [];
  if (!isRecord(run) || !Array.isArray(run.tasks)) return out;
  for (const task of run.tasks) {
    if (!isRecord(task) || !Array.isArray(task.acceptanceCriteria)) continue;
    for (const criterion of task.acceptanceCriteria) {
      if (!isRecord(criterion) || !isRecord(criterion.verification)) continue;
      const type = criterion.verification.type;
      if (type !== 'test' && type !== 'artifact_sha256') continue;
      const expectedExitCode = type === 'test'
        ? (Number.isInteger(criterion.verification.expectExitCode) ? criterion.verification.expectExitCode : 0)
        : null;
      out.push({
        taskId: task.id, criterionId: criterion.id,
        gateCriterionId: mergeTrainCriterionGateId(task.id, criterion.id),
        checkName: mergeTrainCriterionCheckName(run.runId, task.id, criterion.id),
        type, expectedExitCode,
        command: typeof criterion.verification.command === 'string' ? criterion.verification.command : null,
        name: typeof criterion.verification.name === 'string' ? criterion.verification.name : null,
        sha256: typeof criterion.verification.sha256 === 'string' ? criterion.verification.sha256 : null,
      });
    }
  }
  return out;
}

/** Stable digest of one trusted CI command definition (server-side config). */
export function mergeTrainCommandDigest(command) {
  return localCISha256({
    id: command.id, category: command.category, argv: [...command.argv], expectExitCode: command.expectExitCode,
  });
}

/** Deterministic test version derived from the actual registered CI command. */
export function mergeTrainTestVersion(command) {
  return `merge-train-ci:${command.id}:${mergeTrainCommandDigest(command)}`;
}

function measuredCommand(ciResult, command) {
  const list = Array.isArray(ciResult?.commands) ? ciResult.commands : [];
  return list.find((entry) => isRecord(entry)
    && entry.id === command.id && entry.category === command.category) ?? null;
}

function mappingKey(runId, taskId, criterionId) {
  return `${runId}\u0000${taskId}\u0000${criterionId}`;
}

/**
 * Validate + normalize the owner's explicit criterion -> trusted CI command
 * mapping and negative-control -> trusted CI command mapping.
 *
 * `entries` are the queued queue candidates being reviewed (with runId);
 * `runsByRunId` is a Map runId -> persisted lifecycle run doc.
 *
 * Returns { criteria, negativeControls } (both sorted, fixed shape).
 */
export function normalizeDeliveryEvidenceSubmission({ body, commands, entries, runsByRunId }) {
  if (!Array.isArray(commands) || commands.length === 0) {
    fail('merge_train/delivery_evidence_unavailable', 'the trusted merge-train CI command config is unavailable', 409);
  }
  const commandById = new Map(commands.map((command) => [command.id, command]));
  const expectedTest = new Map();
  const expectedAll = new Map();
  const entryRunIds = new Set();
  for (const entry of entries) {
    if (!nonEmptyString(entry.runId)) fail('merge_train/delivery_evidence_run_missing', 'a queued candidate has no lifecycle run to map', 409);
    entryRunIds.add(entry.runId);
    const run = typeof runsByRunId?.get === 'function' ? runsByRunId.get(entry.runId) : runsByRunId?.[entry.runId];
    if (!isRecord(run)) fail('merge_train/delivery_evidence_run_missing', 'a queued lifecycle run could not be read', 409);
    for (const criterion of mergeTrainRunCriteria(run)) {
      expectedAll.set(mappingKey(entry.runId, criterion.taskId, criterion.criterionId), { ...criterion, runId: entry.runId });
      if (criterion.type === 'test') {
        expectedTest.set(mappingKey(entry.runId, criterion.taskId, criterion.criterionId), { ...criterion, runId: entry.runId });
      }
    }
  }

  const criteriaRaw = body?.criteria;
  const negativeRaw = body?.negativeControls;
  if (!Array.isArray(criteriaRaw)) fail('merge_train/delivery_evidence_criteria_required', 'criteria must be an array mapping test criteria to trusted CI commands', 400);
  if (!Array.isArray(negativeRaw)) fail('merge_train/delivery_evidence_negative_controls_required', 'negativeControls must be an array mapping criteria to trusted negative-control CI commands', 400);
  if (criteriaRaw.length > V7_MERGE_TRAIN_DELIVERY_EVIDENCE_MAX_MAPPINGS || negativeRaw.length > V7_MERGE_TRAIN_DELIVERY_EVIDENCE_MAX_MAPPINGS) {
    fail('merge_train/delivery_evidence_too_many_mappings', 'too many delivery-evidence mappings', 400);
  }

  const mappingKeys = ['runId', 'taskId', 'criterionId', 'commandId'];
  const validateRow = (raw, label) => {
    if (!isRecord(raw)) fail('merge_train/delivery_evidence_mapping_invalid', `${label} entries must be objects`, 400);
    for (const key of Object.keys(raw)) {
      if (!mappingKeys.includes(key)) fail('merge_train/delivery_evidence_mapping_field', `${label} contains an unsupported field`, 400);
    }
    for (const key of mappingKeys) {
      if (typeof raw[key] !== 'string' || !ID_RE.test(raw[key])) fail('merge_train/delivery_evidence_mapping_invalid', `${label} entry has an invalid ${key}`, 400);
    }
    return raw;
  };

  const criteriaSeen = new Set();
  const criteria = [];
  for (const raw of criteriaRaw) {
    validateRow(raw, 'criteria');
    const key = mappingKey(raw.runId, raw.taskId, raw.criterionId);
    if (criteriaSeen.has(key)) fail('merge_train/delivery_evidence_duplicate_mapping', 'a test criterion is mapped more than once', 400);
    criteriaSeen.add(key);
    const expected = expectedTest.get(key);
    if (!expected) fail('merge_train/delivery_evidence_unknown_criterion', 'a criteria entry does not name a declared test criterion of a queued lifecycle run', 400);
    const command = commandById.get(raw.commandId);
    if (!command) fail('merge_train/delivery_evidence_unknown_command', 'a criteria entry names a command that is not in the trusted merge-train CI config', 400);
    if (command.expectExitCode !== expected.expectedExitCode) {
      fail('merge_train/delivery_evidence_command_expectation_mismatch', 'the trusted CI command expected exit code differs from the criterion expected exit code', 400);
    }
    criteria.push({ runId: raw.runId, taskId: raw.taskId, criterionId: raw.criterionId, commandId: raw.commandId });
  }
  const missingCriteria = [...expectedTest.values()].filter((criterion) => !criteriaSeen.has(mappingKey(criterion.runId, criterion.taskId, criterion.criterionId)));
  if (missingCriteria.length > 0) {
    fail('merge_train/delivery_evidence_incomplete_criteria', 'every declared test criterion of every queued lifecycle run must be mapped to a trusted CI command', 400, {
      missingCriterionCount: missingCriteria.length,
    });
  }

  const negativeSeen = new Set();
  const negativeControls = [];
  for (const raw of negativeRaw) {
    validateRow(raw, 'negativeControls');
    const key = mappingKey(raw.runId, raw.taskId, raw.criterionId);
    if (negativeSeen.has(key)) fail('merge_train/delivery_evidence_duplicate_negative_control', 'a criterion has more than one negative-control mapping', 400);
    negativeSeen.add(key);
    const expected = expectedAll.get(key);
    if (!expected) fail('merge_train/delivery_evidence_unknown_criterion', 'a negativeControls entry does not name a declared criterion of a queued lifecycle run', 400);
    const command = commandById.get(raw.commandId);
    if (!command) fail('merge_train/delivery_evidence_unknown_command', 'a negativeControls entry names a command that is not in the trusted merge-train CI config', 400);
    if (command.expectExitCode === 0) {
      fail('merge_train/delivery_evidence_negative_control_expects_success', 'a registered negative-control CI command must expect a non-zero (failing) exit code', 400);
    }
    // W821 / W820-F2: a trusted command mapped as a criterion command can never
    // also serve as a mandatory negative control (in particular, the criterion's
    // own command). The same measured exit code must not be evidence for both a
    // passing criterion and the failing control that is supposed to validate it.
    if (criteria.some((item) => item.commandId === raw.commandId)) {
      fail(
        'merge_train/delivery_evidence_negative_control_reuses_criterion_command',
        'a negative-control command must be distinct from every criterion command mapped in this submission',
        400,
      );
    }
    negativeControls.push({ runId: raw.runId, taskId: raw.taskId, criterionId: raw.criterionId, commandId: raw.commandId });
  }
  const missingNegative = [...expectedAll.values()].filter((criterion) => !negativeSeen.has(mappingKey(criterion.runId, criterion.taskId, criterion.criterionId)));
  if (missingNegative.length > 0) {
    fail('merge_train/delivery_evidence_missing_negative_control', 'every declared criterion of every queued lifecycle run needs a negative-control CI command mapping', 400, {
      missingCriterionCount: missingNegative.length,
    });
  }

  const byOrder = (a, b) => `${a.runId}|${a.taskId}|${a.criterionId}`.localeCompare(`${b.runId}|${b.taskId}|${b.criterionId}`);
  criteria.sort(byOrder);
  negativeControls.sort(byOrder);
  return { criteria, negativeControls };
}

/**
 * Check a persisted delivery-evidence authorization against the exact current
 * queue state / base / policy / review / config / candidate entries / TTL.
 * Returns blocker codes; an empty array means the authorization applies.
 */
export function deliveryEvidenceAuthorizationBlockers({
  authorization, repository, targetBranch, queueDigest, baseSha, policyDigest, reviewAuthorizationId,
  configDigest, suiteId, entries, nowMs, actorUserId,
} = {}) {
  const blockers = [];
  if (!isRecord(authorization) || authorization.schema !== V7_MERGE_TRAIN_DELIVERY_EVIDENCE_SCHEMA) {
    return ['delivery_evidence_authorization_missing'];
  }
  if (authorization.repository !== repository) blockers.push('delivery_evidence_repository_mismatch');
  if (authorization.targetBranch !== targetBranch) blockers.push('delivery_evidence_target_branch_mismatch');
  if (authorization.queueDigest !== queueDigest) blockers.push('delivery_evidence_queue_changed');
  if (authorization.baseSha !== baseSha) blockers.push('delivery_evidence_base_changed');
  if (authorization.policyDigest !== policyDigest) blockers.push('delivery_evidence_policy_changed');
  if (authorization.reviewAuthorizationId !== reviewAuthorizationId) blockers.push('delivery_evidence_review_changed');
  if (authorization.configDigest !== configDigest) blockers.push('delivery_evidence_config_changed');
  if (authorization.suiteId !== suiteId) blockers.push('delivery_evidence_suite_changed');
  if (actorUserId !== undefined && authorization.actorUserId !== actorUserId) blockers.push('delivery_evidence_actor_mismatch');
  const expiresMs = Date.parse(authorization.expiresAt);
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) blockers.push('delivery_evidence_expired');
  const approvedMs = Date.parse(authorization.approvedAt);
  if (!Number.isFinite(approvedMs) || approvedMs > nowMs + 60_000) blockers.push('delivery_evidence_approved_in_future');
  const expected = Array.isArray(entries) ? entries : [];
  const authorized = Array.isArray(authorization.entries) ? authorization.entries : [];
  if (authorized.length !== expected.length) blockers.push('delivery_evidence_candidate_set_changed');
  else {
    for (let index = 0; index < expected.length; index += 1) {
      const entry = expected[index];
      const saved = authorized[index];
      if (!isRecord(saved) || !isRecord(entry)
        || saved.candidateId !== entry.candidateId
        || saved.candidateSha !== entry.candidateSha
        || saved.treeHash !== entry.treeHash
        || saved.runId !== entry.runId) {
        blockers.push('delivery_evidence_candidate_changed');
        break;
      }
    }
  }
  return [...new Set(blockers)];
}

/**
 * Derive the governed delivery checks + evidence-gate options for one train
 * attempt from the ACTUAL measured CI result. Pure: only reads `ciResult`,
 * the trusted config `commands`, the persisted lifecycle runs and the
 * persisted owner authorization.
 *
 * `entries` must carry the applied entry facts:
 *   { candidateId, runId, appliedCommitSha, appliedTreeHash, parentSha,
 *     sourceCommitSha, sourceTreeHash }

 * Returns { perCandidate: { [candidateId]: { runId, criterionChecks,
 * deliveryChecks, options, errors } } }.
 */
export function buildAttemptDeliveryEvidence({
  authorization, ciResult, commands, configDigest, policyDigest, entries, runsByRunId,
} = {}) {
  const commandById = new Map((Array.isArray(commands) ? commands : []).map((command) => [command.id, command]));
  const perCandidate = {};
  for (const entry of entries) {
    const run = typeof runsByRunId?.get === 'function' ? runsByRunId.get(entry.runId) : runsByRunId?.[entry.runId];
    const errors = [];
    if (!isRecord(run)) {
      errors.push('delivery_evidence_run_missing');
      perCandidate[entry.candidateId] = { runId: entry.runId, criterionChecks: [], deliveryChecks: [], options: null, errors };
      continue;
    }
    const criteria = mergeTrainRunCriteria(run);
    const authCriteria = (Array.isArray(authorization?.criteria) ? authorization.criteria : []).filter((item) => item.runId === entry.runId);
    const authNegative = (Array.isArray(authorization?.negativeControls) ? authorization.negativeControls : []).filter((item) => item.runId === entry.runId);
    const criterionChecks = [];
    const testVersions = {};
    for (const criterion of criteria.filter((item) => item.type === 'test')) {
      const mapping = authCriteria.find((item) => item.taskId === criterion.taskId && item.criterionId === criterion.criterionId);
      const command = mapping ? commandById.get(mapping.commandId) : null;
      if (!mapping || !command) {
        errors.push(`delivery_evidence_criterion_unmapped:${criterion.taskId}:${criterion.criterionId}`);
        criterionChecks.push({ name: criterion.checkName, passed: false, message: 'no mapped trusted CI command' });
        continue;
      }
      const measured = measuredCommand(ciResult, command);
      if (!measured) {
        errors.push(`delivery_evidence_criterion_unmeasured:${criterion.taskId}:${criterion.criterionId}`);
        criterionChecks.push({ name: criterion.checkName, passed: false, message: `trusted CI command ${command.id} was not measured` });
        continue;
      }
      const passed = measured.pass === true && measured.status === 'pass'
        && measured.exitCode === criterion.expectedExitCode
        && measured.timedOut !== true && measured.outputLimitExceeded !== true;
      criterionChecks.push({
        name: criterion.checkName,
        passed,
        message: `merge-train trusted CI command ${command.id} exit ${measured.exitCode ?? 'null'} (expected ${criterion.expectedExitCode})`,
      });
      testVersions[criterion.gateCriterionId] = mergeTrainTestVersion(command);
    }

    const negativeControls = [];
    for (const criterion of criteria) {
      const mapping = authNegative.find((item) => item.taskId === criterion.taskId && item.criterionId === criterion.criterionId);
      const command = mapping ? commandById.get(mapping.commandId) : null;
      if (!mapping || !command) {
        errors.push(`delivery_evidence_negative_control_unmapped:${criterion.taskId}:${criterion.criterionId}`);
        continue;
      }
      const measured = measuredCommand(ciResult, command);
      if (!measured) {
        errors.push(`delivery_evidence_negative_control_unmeasured:${criterion.taskId}:${criterion.criterionId}`);
        continue;
      }
      let outcome = 'missing';
      if (measured.timedOut !== true && Number.isInteger(measured.exitCode)) {
        outcome = measured.exitCode === 0 ? 'passed' : 'failed';
      }
      negativeControls.push({
        criterionId: criterion.gateCriterionId,
        id: `merge-train-negative:${criterion.taskId}:${criterion.criterionId}`,
        command: `merge-train-ci:${command.id}`,
        version: mergeTrainTestVersion(command),
        outcome,
        ...(typeof measured.endedAt === 'string' && Number.isFinite(Date.parse(measured.endedAt)) ? { observedAt: measured.endedAt } : {}),
        ...(Number.isInteger(measured.exitCode) ? { exitCode: measured.exitCode } : {}),
      });
    }

    const changedFiles = Array.isArray(run.integration?.changedFiles)
      ? [...new Set(run.integration.changedFiles.filter((name) => typeof name === 'string'))].sort() : [];
    if (changedFiles.length === 0) errors.push('delivery_evidence_changed_files_missing');
    const treeHash = typeof entry.appliedTreeHash === 'string' ? entry.appliedTreeHash : null;
    if (!treeHash) errors.push('delivery_evidence_composed_tree_missing');
    const options = (treeHash && changedFiles.length > 0) ? {
      declaredChangedFiles: changedFiles,
      bindingFacts: {
        dependencies: {
          'git:tree': treeHash,
          'merge-train:ci-config': configDigest,
          'merge-train:policy': policyDigest,
          'merge-train:suite': (authorization && authorization.suiteId) || null,
        },
        dataset: {
          'git:tree': treeHash,
          'lifecycle:changed-files': changedFiles,
        },
      },
      testVersions,
      negativeControls,
    } : null;

    const deliveryChecks = [
      { name: 'merge-train:ci', passed: true },
      { name: 'merge-train:local-ci-gate', passed: true },
      ...criterionChecks,
    ];
    perCandidate[entry.candidateId] = {
      runId: entry.runId,
      criterionChecks,
      deliveryChecks,
      options,
      errors: [...new Set(errors)],
    };
  }
  return { perCandidate };
}
