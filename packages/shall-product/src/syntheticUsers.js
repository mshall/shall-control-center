// V5 Synthetic Users & Customer Journey Testing — configured personas,
// explicitly synthetic, evidence-bearing journey results, and a deterministic
// local journey runner over owner-supplied observations. The runner evaluates
// declared checks and records owner evidence only: it never drives a browser,
// emulator, network, filesystem or shell.
import { randomUUID } from 'node:crypto';

const now = () => new Date().toISOString();
export const SYNTHETIC_EXPERIENCE_LEVELS = ['novice','intermediate','expert'];
export const SYNTHETIC_JOURNEY_RUNNER = 'local_deterministic_checks';
export const SYNTHETIC_JOURNEY_STEP_KINDS = Object.freeze(['check','evidence']);
export const SYNTHETIC_JOURNEY_STEP_STATUSES = Object.freeze(['pending','passed','failed','skipped']);
export const SYNTHETIC_JOURNEY_CHECK_OPS = Object.freeze(['equals','notEquals','includes','exists','atLeast','atMost','oneOf']);
export const MAX_JOURNEY_STEPS = 20;
export const MAX_JOURNEY_ENVELOPE_CHARS = 8000;
// Existing rows only carry evidence TEXT (max 8000 chars), so structured step
// state rides in that column behind a prefix and is decoded in every run view.
const JOURNEY_ENVELOPE_PREFIX = 'synthetic-journey-state:v1\n';
const JOURNEY_STATE_CHAR_BUDGET = MAX_JOURNEY_ENVELOPE_CHARS - 400;
const JOURNEY_STEP_KEY = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/;

const jsonClone = (value, name, max) => {
  let encoded;
  try {
    encoded = JSON.stringify(value, (_key, v) => {
      if (v === undefined) throw new Error('undefined');
      if (typeof v === 'number' && !Number.isFinite(v)) throw new Error('non-finite');
      if (typeof v === 'bigint' || typeof v === 'function' || typeof v === 'symbol') throw new Error('unsupported');
      return v;
    });
  } catch { throw new Error(`${name} must be JSON-serializable finite data`); }
  if (encoded === undefined) throw new Error(`${name} must be JSON-serializable finite data`);
  if (encoded.length > max) throw new Error(`${name} must serialize to at most ${max} characters`);
  return JSON.parse(encoded);
};
const canonicalJson = (value) => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
};
const jsonEqual = (a, b) => canonicalJson(a) === canonicalJson(b);
const preview = (value, max = 220) => {
  const s = JSON.stringify(value) ?? 'undefined';
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};
const describeExpectation = (expectation) => expectation.op === 'exists' ? 'exists' : `${expectation.op} ${preview(expectation.value, 180)}`;
const mismatchFor = (expectation, observed) => `Expected ${describeExpectation(expectation)}; observed ${preview(observed, 240)}`;
const journeyExpectation = (raw, required) => {
  if (raw == null) { if (required) throw new Error('expect is required for a check step'); return null; }
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('expect must be an object');
  for (const key of Object.keys(raw)) if (!['op','value'].includes(key)) throw new Error(`unknown expect field: ${key}`);
  if (!SYNTHETIC_JOURNEY_CHECK_OPS.includes(raw.op)) throw new Error(`expect.op must be one of ${SYNTHETIC_JOURNEY_CHECK_OPS.join(', ')}`);
  if (raw.op === 'exists') {
    if (raw.value !== undefined) throw new Error('exists expectation does not take a value');
    return { op: 'exists' };
  }
  if (raw.value === undefined) throw new Error(`expect.value is required for ${raw.op}`);
  if (raw.op === 'atLeast' || raw.op === 'atMost') {
    if (typeof raw.value !== 'number' || !Number.isFinite(raw.value)) throw new Error(`${raw.op} value must be a finite number`);
    return { op: raw.op, value: raw.value };
  }
  const value = jsonClone(raw.value, 'expect.value', 600);
  if (raw.op === 'oneOf') {
    if (!Array.isArray(value) || value.length < 1 || value.length > 50) throw new Error('oneOf value must be an array of between 1 and 50 items');
    return { op: 'oneOf', value };
  }
  return { op: raw.op, value };
};
const evaluateExpectation = (expectation, observed) => {
  switch (expectation.op) {
    case 'equals': return jsonEqual(observed, expectation.value);
    case 'notEquals': return !jsonEqual(observed, expectation.value);
    case 'includes':
      if (typeof observed === 'string' && typeof expectation.value === 'string') return observed.includes(expectation.value);
      return Array.isArray(observed) && observed.some((item) => jsonEqual(item, expectation.value));
    case 'exists': return observed !== null && observed !== undefined;
    case 'atLeast': return typeof observed === 'number' && observed >= expectation.value;
    case 'atMost': return typeof observed === 'number' && observed <= expectation.value;
    case 'oneOf': return expectation.value.some((item) => jsonEqual(item, observed));
    default: return false;
  }
};
const journeyStepDefinitions = (steps) => {
  if (!Array.isArray(steps) || steps.length === 0) throw new Error('steps must be a non-empty array');
  if (steps.length > MAX_JOURNEY_STEPS) throw new Error(`steps may contain at most ${MAX_JOURNEY_STEPS} items`);
  const seen = new Set();
  return steps.map((raw, index) => {
    if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`step ${index + 1} must be an object`);
    for (const key of Object.keys(raw)) if (!['key','title','kind','expect','description'].includes(key)) throw new Error(`step ${index + 1} has unknown field: ${key}`);
    if (typeof raw.key !== 'string' || !JOURNEY_STEP_KEY.test(raw.key)) throw new Error('step key must start with a letter and contain only letters, numbers, "_" or "-" (max 48 characters)');
    if (seen.has(raw.key)) throw new Error(`duplicate step key: ${raw.key}`);
    seen.add(raw.key);
    if (!SYNTHETIC_JOURNEY_STEP_KINDS.includes(raw.kind)) throw new Error(`step kind must be one of ${SYNTHETIC_JOURNEY_STEP_KINDS.join(', ')}`);
    return {
      key: raw.key, title: text(raw.title, 'title', 200, true), kind: raw.kind, description: text(raw.description, 'description', 500),
      expectation: journeyExpectation(raw.expect, raw.kind === 'check'),
      status: 'pending', attempts: 0, hasObserved: false, observed: null, evidence: null, note: null, reason: null, mismatch: null, evaluatedAt: null,
    };
  });
};
const decodeJourneyState = (raw) => {
  if (typeof raw !== 'string' || !raw.startsWith(JOURNEY_ENVELOPE_PREFIX)) return null;
  try {
    const state = JSON.parse(raw.slice(JOURNEY_ENVELOPE_PREFIX.length));
    if (!state || state.kind !== 'synthetic_journey_plan' || state.version !== 1 || !Array.isArray(state.steps)) return null;
    if (!state.steps.every((step) => step && typeof step.key === 'string' && SYNTHETIC_JOURNEY_STEP_STATUSES.includes(step.status))) return null;
    return state;
  } catch { return null; }
};
const encodeJourneyState = (state, limit = MAX_JOURNEY_ENVELOPE_CHARS) => {
  const encoded = JOURNEY_ENVELOPE_PREFIX + JSON.stringify(state);
  if (encoded.length > limit) throw new Error(`journey evidence exceeds the ${MAX_JOURNEY_ENVELOPE_CHARS}-character storage budget; shorten step evidence/notes/descriptions or declare fewer steps`);
  return encoded;
};
const journeySummary = (state) => {
  const count = (status) => state.steps.filter((step) => step.status === status).length;
  const declaredSteps = state.steps.length; const passedSteps = count('passed'); const failedSteps = count('failed');
  const skippedSteps = count('skipped'); const pendingSteps = count('pending'); const executedSteps = passedSteps + failedSteps;
  return {
    declaredSteps, executedSteps, passedSteps, failedSteps, skippedSteps, pendingSteps,
    attemptsTotal: state.steps.reduce((n, step) => n + (step.attempts ?? 0), 0),
    stepPassRate: executedSteps ? { numerator: passedSteps, denominator: executedSteps, value: passedSteps / executedSteps } : null,
    completionRate: declaredSteps ? { numerator: executedSteps, denominator: declaredSteps, value: executedSteps / declaredSteps } : null,
    allStepsPassed: declaredSteps > 0 && passedSteps === declaredSteps,
    stoppedOnFailure: Boolean(state.stopOnFailure) && failedSteps > 0,
    pendingStepKeys: state.steps.filter((step) => step.status === 'pending').map((step) => step.key),
    failedStepKeys: state.steps.filter((step) => step.status === 'failed').map((step) => step.key),
  };
};
const buildJourneyEvidence = (state) => {
  const summary = journeySummary(state);
  const parts = state.steps.map((step, index) => {
    let line = `${index + 1}. [${step.status}] ${step.title} (${step.key})`;
    if (step.evidence) line += ` — evidence: ${step.evidence}`;
    else if (step.mismatch) line += ` — ${step.mismatch}`;
    if (step.status === 'skipped' && step.reason) line += ` — reason: ${step.reason}`;
    return line;
  });
  return `Local deterministic journey evidence (synthetic only; not human usability research). Steps: ${summary.passedSteps}/${summary.declaredSteps} passed, ${summary.failedSteps} failed, ${summary.skippedSteps} skipped, ${summary.pendingSteps} not executed. ${parts.join(' | ')}`;
};
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};
const stringList = (value, name, max = 100) => {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > max || value.some((v) => typeof v !== 'string' || v.length > 1000)) throw new Error(`${name} must be an array of strings`);
  return value.map((v) => v.trim()).filter(Boolean);
};
const nonNegInt = (value, name, required = false) => {
  if (value == null && !required) return null;
  const n = Number(value); if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer`); return n;
};
const bool = (v) => v === true || v === 1 || v === '1' || v === 'true';

export class SyntheticUserService {
  constructor(db) { this.db = db; }
  #personaRow(id) { return this.db.prepare('SELECT * FROM synthetic_personas WHERE id = ?').get(id) ?? null; }
  #personaView(row) {
    if (!row) return null;
    return {
      id: row.id, projectId: row.project_id, name: row.name, role: row.role, goals: JSON.parse(row.goals_json || '[]'),
      experienceLevel: row.experience_level, language: row.language, accessibilityNeeds: row.accessibility_needs ?? null,
      device: row.device ?? null, permissions: JSON.parse(row.permissions_json || '[]'), domainKnowledge: row.domain_knowledge ?? null,
      expectedWorkflows: JSON.parse(row.expected_workflows_json || '[]'), expectedOutcomes: JSON.parse(row.expected_outcomes_json || '[]'),
      allowedTestData: row.allowed_test_data ?? null, createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  createPersona({ projectId, name, role, goals = [], experienceLevel = 'intermediate', language = 'en', accessibilityNeeds = null, device = null, permissions = [], domainKnowledge = null, expectedWorkflows = [], expectedOutcomes = [], allowedTestData = null } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    if (!SYNTHETIC_EXPERIENCE_LEVELS.includes(experienceLevel)) throw new Error('invalid experience level');
    const id = `sp_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare(`INSERT INTO synthetic_personas (id,project_id,name,role,goals_json,experience_level,language,accessibility_needs,device,permissions_json,domain_knowledge,expected_workflows_json,expected_outcomes_json,allowed_test_data,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, projectId, text(name, 'name', 160, true), text(role, 'role', 160, true), JSON.stringify(stringList(goals, 'goals')), experienceLevel, text(language, 'language', 30, true), text(accessibilityNeeds, 'accessibilityNeeds', 2000), text(device, 'device', 160), JSON.stringify(stringList(permissions, 'permissions')), text(domainKnowledge, 'domainKnowledge', 2000), JSON.stringify(stringList(expectedWorkflows, 'expectedWorkflows')), JSON.stringify(stringList(expectedOutcomes, 'expectedOutcomes')), text(allowedTestData, 'allowedTestData', 2000), at, at);
    return this.getPersona(id);
  }
  getPersona(id) { return this.#personaView(this.#personaRow(id)); }
  listPersonas({ projectId } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    return this.db.prepare('SELECT * FROM synthetic_personas WHERE project_id = ? ORDER BY created_at ASC, rowid ASC LIMIT 300').all(projectId).map((r) => this.#personaView(r));
  }
  #runRow(id) { return this.db.prepare('SELECT * FROM synthetic_journey_runs WHERE id = ?').get(id) ?? null; }
  #journeyView(state, row) {
    return {
      runId: row.id, projectId: row.project_id, personaId: row.persona_id, runStatus: row.status,
      kind: 'local_deterministic_journey', version: 1, runner: SYNTHETIC_JOURNEY_RUNNER,
      stopOnFailure: Boolean(state.stopOnFailure), declaredAt: state.declaredAt ?? null, finishedAt: state.finishedAt ?? null,
      taskSuccess: row.task_success == null ? null : Boolean(row.task_success), evidence: state.evidence ?? null,
      labels: { evidenceType: 'synthetic_persona_journey_steps', synthetic: true, syntheticOnly: true, notHumanResearch: true, humanResearch: false, browserExecuted: false, networkExecuted: false, emulatorExecuted: false, localChecksExecuted: true },
      capabilities: { localDeterministicChecks: true, ownerSuppliedEvidence: true, browser: false, emulator: false, network: false, filesystem: false, shell: false, screenshots: false },
      steps: state.steps.map((step) => ({
        key: step.key, title: step.title, kind: step.kind, description: step.description ?? null, expectation: step.expectation ?? null,
        status: step.status, attempts: step.attempts ?? 0, hasObserved: Boolean(step.hasObserved), observed: step.hasObserved ? step.observed : null,
        evidence: step.evidence ?? null, mismatch: step.mismatch ?? null, note: step.note ?? null, reason: step.reason ?? null, evaluatedAt: step.evaluatedAt ?? null,
      })),
      summary: journeySummary(state),
    };
  }
  #runView(row) {
    if (!row) return null;
    const persona = this.#personaRow(row.persona_id);
    const journeyState = decodeJourneyState(row.evidence);
    const evidence = journeyState ? journeyState.evidence ?? null : row.evidence ?? null;
    return {
      id: row.id, projectId: row.project_id, personaId: row.persona_id, personaName: persona?.name ?? null, personaRole: persona?.role ?? null,
      title: row.title, environment: row.environment, applicationUrl: row.application_url ?? null, status: row.status,
      taskSuccess: row.task_success == null ? null : Boolean(row.task_success), interactions: row.interactions ?? null, durationMs: row.duration_ms ?? null,
      validationFailures: row.validation_failures, navigationIssues: row.navigation_issues, missingFeedback: row.missing_feedback,
      unnecessarySteps: row.unnecessary_steps, recoveryNotes: row.recovery_notes ?? null, accessibilityIssues: row.accessibility_issues ?? null,
      mobileIssues: row.mobile_issues ?? null, missingPermissions: row.missing_permissions ?? null, evidence,
      notes: row.notes ?? null, recordedBy: row.recorded_by ?? null, recordedAt: row.recorded_at ?? null, createdAt: row.created_at, updatedAt: row.updated_at,
      labels: { evidenceType: 'synthetic_persona_result', notHumanResearch: true },
      journey: journeyState ? this.#journeyView(journeyState, row) : null,
    };
  }
  createRun({ projectId, personaId, title, environment = 'synthetic', applicationUrl = null } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    const persona = this.#personaRow(personaId); if (!persona || persona.project_id !== projectId) throw new Error('persona not found in the explicit project');
    const id = `sj_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare('INSERT INTO synthetic_journey_runs (id,project_id,persona_id,title,environment,application_url,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, projectId, personaId, text(title, 'title', 240, true), text(environment, 'environment', 80, true), text(applicationUrl, 'applicationUrl', 2000), 'planned', at, at);
    return this.getRun(id);
  }
  getRun(id) { return this.#runView(this.#runRow(id)); }
  listRuns({ projectId = null, personaId = null, status = null } = {}) {
    let sql = 'SELECT * FROM synthetic_journey_runs WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (personaId) { sql += ' AND persona_id = ?'; args.push(personaId); }
    if (status) { sql += ' AND status = ?'; args.push(status); }
    sql += ' ORDER BY created_at DESC LIMIT 300';
    return this.db.prepare(sql).all(...args).map((r) => this.#runView(r));
  }
  #writeResult(runId, { success, interactions, durationMs, validationFailures = 0, navigationIssues = 0, missingFeedback = 0, unnecessarySteps = 0, recoveryNotes = null, accessibilityIssues = null, mobileIssues = null, missingPermissions = null, evidence, notes = null, recordedBy = 'owner', at }) {
    this.db.prepare(`UPDATE synthetic_journey_runs SET status='completed', task_success=?, interactions=?, duration_ms=?, validation_failures=?, navigation_issues=?, missing_feedback=?, unnecessary_steps=?, recovery_notes=?, accessibility_issues=?, mobile_issues=?, missing_permissions=?, evidence=?, notes=?, recorded_by=?, recorded_at=?, updated_at=? WHERE id=?`).run(success, interactions, durationMs, validationFailures, navigationIssues, missingFeedback, unnecessarySteps, recoveryNotes, accessibilityIssues, mobileIssues, missingPermissions, evidence, notes, recordedBy, at, at, runId);
  }
  #plannedJourney(runId, action) {
    const row = this.#runRow(runId); if (!row) throw new Error('synthetic journey run not found');
    if (row.status !== 'planned') throw new Error(`journey run is ${row.status}; only planned runs can ${action}`);
    const state = decodeJourneyState(row.evidence);
    if (!state) throw new Error('no local journey plan is declared for this run');
    return { row, state };
  }
  #saveJourney(runId, state, at, limit = JOURNEY_STATE_CHAR_BUDGET) {
    const encoded = encodeJourneyState(state, limit);
    this.db.prepare('UPDATE synthetic_journey_runs SET evidence = ?, updated_at = ? WHERE id = ?').run(encoded, at, runId);
    return this.getRun(runId);
  }
  recordResult(runId, { taskSuccess, interactions, durationMs, validationFailures = 0, navigationIssues = 0, missingFeedback = 0, unnecessarySteps = 0, recoveryNotes = null, accessibilityIssues = null, mobileIssues = null, missingPermissions = null, evidence, notes = null, recordedBy = 'owner' } = {}) {
    const row = this.#runRow(runId); if (!row) throw new Error('synthetic journey run not found');
    if (row.status !== 'planned') throw new Error(`journey run is ${row.status}; only planned runs can record a result`);
    if (decodeJourneyState(row.evidence)) throw new Error('journey run has a declared local journey; use finishJourney to complete it');
    if (taskSuccess === undefined) throw new Error('taskSuccess boolean is required');
    const success = bool(taskSuccess) ? 1 : 0;
    const inter = nonNegInt(interactions, 'interactions', true); const dur = nonNegInt(durationMs, 'durationMs', true);
    const vf = nonNegInt(validationFailures, 'validationFailures'); const ni = nonNegInt(navigationIssues, 'navigationIssues');
    const mf = nonNegInt(missingFeedback, 'missingFeedback'); const us = nonNegInt(unnecessarySteps, 'unnecessarySteps');
    const ev = text(evidence, 'evidence', 8000, true); const at = now();
    this.#writeResult(runId, {
      success, interactions: inter, durationMs: dur, validationFailures: vf ?? 0, navigationIssues: ni ?? 0, missingFeedback: mf ?? 0, unnecessarySteps: us ?? 0,
      recoveryNotes: text(recoveryNotes, 'recoveryNotes', 4000), accessibilityIssues: text(accessibilityIssues, 'accessibilityIssues', 4000),
      mobileIssues: text(mobileIssues, 'mobileIssues', 4000), missingPermissions: text(missingPermissions, 'missingPermissions', 4000),
      evidence: ev, notes: text(notes, 'notes', 4000), recordedBy: recordedBy || 'owner', at,
    });
    return this.getRun(runId);
  }
  getJourney(runId) {
    const row = this.#runRow(runId); if (!row) return null;
    const state = decodeJourneyState(row.evidence);
    return state ? this.#journeyView(state, row) : null;
  }
  planJourney(runId, { steps, stopOnFailure = false } = {}) {
    const row = this.#runRow(runId); if (!row) throw new Error('synthetic journey run not found');
    if (row.status !== 'planned') throw new Error(`journey run is ${row.status}; only planned runs can declare a local journey`);
    if (row.evidence != null && row.evidence !== '') throw new Error('journey run already has evidence; declare a local journey on a fresh planned run');
    if (typeof stopOnFailure !== 'boolean') throw new Error('stopOnFailure must be a boolean');
    const declared = journeyStepDefinitions(steps); const at = now();
    const state = { kind: 'synthetic_journey_plan', version: 1, runner: SYNTHETIC_JOURNEY_RUNNER, stopOnFailure, declaredAt: at, finishedAt: null, evidence: null, steps: declared };
    return this.#saveJourney(runId, state, at);
  }
  recordJourneyStep(runId, stepKey, input = {}) {
    const { state } = this.#plannedJourney(runId, 'record journey steps');
    if (input == null || typeof input !== 'object' || Array.isArray(input)) throw new Error('step input must be an object');
    for (const key of Object.keys(input)) if (!['observed','evidence','note'].includes(key)) throw new Error(`unknown step input field: ${key}`);
    const step = state.steps.find((candidate) => candidate.key === stepKey);
    if (!step) throw new Error(`journey step not found: ${stepKey}`);
    if (step.status === 'passed') throw new Error(`journey step ${stepKey} is already passed`);
    if (step.status === 'skipped') throw new Error(`journey step ${stepKey} is skipped`);
    if (state.stopOnFailure) {
      const failed = state.steps.find((candidate) => candidate.status === 'failed');
      if (failed && failed.key !== step.key) throw new Error(`journey is stopped after failed step ${failed.key}; retry it or finish the journey`);
    }
    const hasObserved = Object.prototype.hasOwnProperty.call(input, 'observed');
    let evidence = text(input.evidence, 'evidence', 1500); if (evidence === '') evidence = null;
    let note = text(input.note, 'note', 500); if (note === '') note = null;
    if (step.kind === 'evidence' && !evidence) throw new Error(`evidence is required for evidence step ${stepKey}`);
    let observed = null; let hasObs = false;
    if (hasObserved) { observed = jsonClone(input.observed, 'observed', 1500); hasObs = true; }
    if (step.expectation && !hasObs) throw new Error(`observed is required for step ${stepKey} (${step.expectation.op})`);
    let passed = true; let mismatch = null;
    if (step.expectation && !evaluateExpectation(step.expectation, observed)) { passed = false; mismatch = mismatchFor(step.expectation, observed); }
    const at = now();
    step.status = passed ? 'passed' : 'failed'; step.attempts = (step.attempts ?? 0) + 1;
    step.hasObserved = hasObs; step.observed = hasObs ? observed : null; step.mismatch = mismatch;
    step.evidence = passed ? evidence : (evidence ?? `Expectation not met: ${mismatch}`);
    step.note = note; step.reason = null; step.evaluatedAt = at;
    return this.#saveJourney(runId, state, at);
  }
  skipJourneyStep(runId, stepKey, { reason } = {}) {
    const { state } = this.#plannedJourney(runId, 'skip journey steps');
    const step = state.steps.find((candidate) => candidate.key === stepKey);
    if (!step) throw new Error(`journey step not found: ${stepKey}`);
    if (step.status !== 'pending') throw new Error(`journey step ${stepKey} is ${step.status}; only pending steps can be skipped`);
    const why = text(reason, 'reason', 1000, true); const at = now();
    step.status = 'skipped'; step.reason = why; step.evaluatedAt = at;
    return this.#saveJourney(runId, state, at);
  }
  finishJourney(runId, input = {}) {
    if (input == null || typeof input !== 'object' || Array.isArray(input)) throw new Error('finish input must be an object');
    if (Object.prototype.hasOwnProperty.call(input, 'taskSuccess')) throw new Error('taskSuccess is derived from recorded journey steps and cannot be supplied');
    const { state } = this.#plannedJourney(runId, 'finish');
    const summary = journeySummary(state);
    const pending = state.steps.filter((step) => step.status === 'pending');
    if (pending.length && !summary.stoppedOnFailure) throw new Error(`journey still has pending steps: ${pending.map((step) => step.key).join(', ')}`);
    const {
      interactions, durationMs, validationFailures = 0, navigationIssues = 0, missingFeedback = 0, unnecessarySteps = 0,
      recoveryNotes = null, accessibilityIssues = null, mobileIssues = null, missingPermissions = null,
      evidence = null, notes = null, recordedBy = 'local_runner',
    } = input;
    const inter = nonNegInt(interactions, 'interactions', true); const dur = nonNegInt(durationMs, 'durationMs', true);
    const vf = nonNegInt(validationFailures, 'validationFailures') ?? 0; const ni = nonNegInt(navigationIssues, 'navigationIssues') ?? 0;
    const mf = nonNegInt(missingFeedback, 'missingFeedback') ?? 0; const us = nonNegInt(unnecessarySteps, 'unnecessarySteps') ?? 0;
    const supplemental = text(evidence, 'evidence', 2000); const noteText = text(notes, 'notes', 4000);
    const by = text(String(recordedBy || 'local_runner'), 'recordedBy', 160, true); const at = now();
    const auto = buildJourneyEvidence(state);
    let human = supplemental ? `${supplemental}\n\n${auto}` : auto;
    state.finishedAt = at; state.evidence = '';
    const base = encodeJourneyState(state, MAX_JOURNEY_ENVELOPE_CHARS).length;
    const room = Math.min(3000, MAX_JOURNEY_ENVELOPE_CHARS - base);
    if (room < 120) throw new Error(`journey evidence exceeds the ${MAX_JOURNEY_ENVELOPE_CHARS}-character storage budget; shorten step evidence/notes before finishing`);
    human = human.slice(0, room);
    const candidate = (n) => n >= human.length ? human : `${human.slice(0, n)}…`;
    state.evidence = candidate(human.length);
    if (encodeJourneyState(state, Number.MAX_SAFE_INTEGER).length > MAX_JOURNEY_ENVELOPE_CHARS) {
      // JSON escaping can make a human-readable summary longer than its string
      // length; trim until the serialized envelope fits the existing column budget.
      let lo = 0; let hi = human.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        state.evidence = candidate(mid);
        if (encodeJourneyState(state, Number.MAX_SAFE_INTEGER).length <= MAX_JOURNEY_ENVELOPE_CHARS) lo = mid; else hi = mid - 1;
      }
      state.evidence = candidate(lo);
    }
    const encoded = encodeJourneyState(state);
    this.#writeResult(runId, {
      success: summary.allStepsPassed ? 1 : 0, interactions: inter, durationMs: dur, validationFailures: vf, navigationIssues: ni, missingFeedback: mf, unnecessarySteps: us,
      recoveryNotes: text(recoveryNotes, 'recoveryNotes', 4000), accessibilityIssues: text(accessibilityIssues, 'accessibilityIssues', 4000),
      mobileIssues: text(mobileIssues, 'mobileIssues', 4000), missingPermissions: text(missingPermissions, 'missingPermissions', 4000),
      evidence: encoded, notes: noteText, recordedBy: by, at,
    });
    return this.getRun(runId);
  }
  closeRun(runId, { status, reason } = {}) {
    const row = this.#runRow(runId); if (!row) throw new Error('synthetic journey run not found');
    if (!['failed','cancelled'].includes(status)) throw new Error('status must be failed or cancelled');
    if (row.status !== 'planned') throw new Error(`journey run is ${row.status}; only planned runs can be closed`);
    const why = text(reason, 'reason', 4000, true); const at = now();
    this.db.prepare('UPDATE synthetic_journey_runs SET status=?, notes=COALESCE(?, notes), updated_at=? WHERE id=?').run(status, why, at, runId);
    return this.getRun(runId);
  }
  summary({ projectId } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    const personas = this.listPersonas({ projectId }); const runs = this.listRuns({ projectId }); const completed = runs.filter((r) => r.status === 'completed');
    const successes = completed.filter((r) => r.taskSuccess).length; const failures = completed.filter((r) => r.taskSuccess === false).length;
    const avg = (key) => completed.length ? Math.round((completed.reduce((sum, r) => sum + (r[key] ?? 0), 0) / completed.length) * 10) / 10 : null;
    const journeyRuns = completed.filter((r) => r.journey);
    const js = journeyRuns.reduce((acc, r) => {
      const s = r.journey.summary;
      acc.declaredSteps += s.declaredSteps; acc.passedSteps += s.passedSteps; acc.failedSteps += s.failedSteps;
      acc.skippedSteps += s.skippedSteps; acc.pendingSteps += s.pendingSteps;
      return acc;
    }, { declaredSteps: 0, passedSteps: 0, failedSteps: 0, skippedSteps: 0, pendingSteps: 0 });
    const journeyExecuted = js.passedSteps + js.failedSteps;
    return {
      projectId, personas: personas.length, totalRuns: runs.length, completedRuns: completed.length, successes, failures,
      plannedRuns: runs.filter((r) => r.status === 'planned').length, closedRuns: runs.filter((r) => ['failed','cancelled'].includes(r.status)).length,
      taskSuccessRate: completed.length ? { numerator: successes, denominator: completed.length, value: successes / completed.length } : null,
      meanInteractions: avg('interactions'), meanDurationMs: avg('durationMs'),
      totalValidationFailures: completed.reduce((n, r) => n + r.validationFailures, 0), totalNavigationIssues: completed.reduce((n, r) => n + r.navigationIssues, 0),
      journeySteps: {
        completedJourneyRuns: journeyRuns.length, declaredSteps: js.declaredSteps, executedSteps: journeyExecuted,
        passedSteps: js.passedSteps, failedSteps: js.failedSteps, skippedSteps: js.skippedSteps, pendingSteps: js.pendingSteps,
        stepPassRate: journeyExecuted ? { numerator: js.passedSteps, denominator: journeyExecuted, value: js.passedSteps / journeyExecuted } : null,
        completionRate: js.declaredSteps ? { numerator: journeyExecuted, denominator: js.declaredSteps, value: journeyExecuted / js.declaredSteps } : null,
        note: 'Local deterministic step results from completed journey runs only. Step pass rate uses evaluated steps (passed + failed) as the denominator; skipped and pending steps are reported separately. No browser, emulator or network was executed.',
      },
      note: 'Synthetic persona results only; not genuine human usability research or customer feedback. Rates use completed runs as the denominator; small samples limit confidence.',
    };
  }
}
