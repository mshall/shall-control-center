// V10 QA-01 / SW-357-F2 — W646-O1 fix: strict raw JSON duplicate-member scan
// for the persisted v7.qualification.dossier.v1 verificationDossier input.
//
// Task: QA01-DOSSIER-O1-FIX (w647). W646-O1 Low was that JSON.parse silently
// keeps the last of duplicate object member names at any depth (escaped names
// included), so the raw text was ambiguous even though the decoded object was
// digested. This suite pins the fix:
//   - the bounded one-pass scanner reports well-formed JSON without duplicate
//     member names as 'ok' (never rejecting valid JSON);
//   - duplicate member names at any depth, escaped/unicode-equivalent names
//     and __proto__ duplicates are 'duplicate';
//   - malformed syntax (with or without duplicate-looking names) is 'malformed'
//     and the reader keeps the existing input_parse corruptionReason;
//   - the reader maps a well-formed duplicate-member bundle to blocked /
//     wired:false / report:null / corruptionReason input_duplicate_member,
//     before schema, digest or pure evaluation, without echoing raw text or
//     duplicate member names, without prototype pollution and without repair.
//
// Local-only, in-memory SQLite, synthetic fixtures, no Keychain/SecureStore,
// no real data, no network. Run from apps/local-runtime:
//   node --test test/v10-qa01-dossier-o1-fix.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import {
  V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA,
  V7_QUALIFICATION_DOSSIER_INPUT_VERSION,
  V7_QUALIFICATION_DOSSIER_STATE_KEY,
  createV7QualificationEvidenceReader,
  digestV7QualificationDossierInput,
  scanV7QualificationDossierInputJson,
} from '../src/v7QualificationWiring.js';
import {
  VERIFICATION_DOSSIER_AREAS,
  predeclareVerificationDossierPlan,
} from '../../../packages/shall-product/src/verificationDossier.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const WIRING_SOURCE = readFileSync(join(HERE, '../src/v7QualificationWiring.js'), 'utf8');

const T0 = Date.parse('2026-12-24T00:00:00.000Z');
const T_BUILD = Date.parse('2026-12-24T00:05:00.000Z');
const T_EVIDENCE = Date.parse('2026-12-24T00:10:00.000Z');
const T_ATTEST = Date.parse('2026-12-24T00:12:00.000Z');
const T_NOW = Date.parse('2026-12-24T00:20:00.000Z');
const NOW_ISO = new Date(T_NOW).toISOString();
const BUILD_HASH = `sha256:${'c'.repeat(64)}`;

const SENTINELS = Object.freeze({
  dossierId: 'W647_DOSSIER_ID_SENTINEL_MUST_NOT_ECHO',
  candidateId: 'W647_CANDIDATE_ID_SENTINEL_MUST_NOT_ECHO',
  buildId: 'W647_BUILD_ID_SENTINEL_MUST_NOT_ECHO',
  candidateLabel: 'W647_CANDIDATE_LABEL_SENTINEL_MUST_NOT_ECHO',
  sourceRevision: 'W647_SOURCE_REVISION_SENTINEL_MUST_NOT_ECHO',
  candidateVersion: 'W647_CANDIDATE_VERSION_SENTINEL_MUST_NOT_ECHO',
  scopeLabel: 'W647_SCOPE_LABEL_SENTINEL_MUST_NOT_ECHO',
  evidenceNote: 'W647_EVIDENCE_NOTE_SENTINEL_MUST_NOT_ECHO',
  evidenceRef: 'W647_EVIDENCE_REF_SENTINEL_MUST_NOT_ECHO',
  attestationName: 'W647_ATTESTATION_NAME_SENTINEL_MUST_NOT_ECHO',
  attestationNotes: 'W647_ATTESTATION_NOTES_SENTINEL_MUST_NOT_ECHO',
  signature: 'W647_SIGNATURE_SENTINEL_MUST_NOT_ECHO',
  assignmentRef: 'W647_ASSIGNMENT_REF_SENTINEL_MUST_NOT_ECHO',
  defectTitle: 'W647_DEFECT_TITLE_SENTINEL_MUST_NOT_ECHO',
  findingTitle: 'W647_FINDING_TITLE_SENTINEL_MUST_NOT_ECHO',
  gateReason: 'W647_GATE_REASON_SENTINEL_MUST_NOT_ECHO',
});
const SENTINEL_VALUES = Object.freeze(Object.values(SENTINELS));

function assertSanitized(bundle, label = 'response') {
  const serialized = JSON.stringify(bundle);
  for (const sentinel of SENTINEL_VALUES) {
    assert.equal(serialized.includes(sentinel), false, `${label} must not echo ${sentinel}`);
  }
}

function makePlan(scopes = [{ kind: 'general', label: SENTINELS.scopeLabel }]) {
  return predeclareVerificationDossierPlan(
    { dossierId: SENTINELS.dossierId, scopes },
    { now: T0 },
  );
}

function makeCandidate() {
  return {
    candidateId: SENTINELS.candidateId,
    buildId: SENTINELS.buildId,
    buildHash: BUILD_HASH,
    builtAt: T_BUILD,
    implementerIds: ['impl-alice', 'impl-bob'],
    sourceRevision: SENTINELS.sourceRevision,
    label: SENTINELS.candidateLabel,
    version: SENTINELS.candidateVersion,
  };
}

function binding() {
  return {
    candidateId: SENTINELS.candidateId,
    buildId: SENTINELS.buildId,
    buildHash: BUILD_HASH,
  };
}

function evidenceId(scopeId, area) {
  return `ev:${scopeId}:${area}`;
}

function evidenceFor(plan) {
  const out = [];
  for (const scope of plan.scopes) {
    for (const area of VERIFICATION_DOSSIER_AREAS) {
      out.push({
        evidenceId: evidenceId(scope.scopeId, area),
        scopeId: scope.scopeId,
        area,
        ...binding(),
        status: 'passed',
        observedAt: T_EVIDENCE,
        evidenceRefs: [`receipt:${SENTINELS.evidenceRef}:${scope.scopeId}:${area}`],
        checks: [{ checkId: 'core', status: 'passed' }],
        notes: SENTINELS.evidenceNote,
      });
    }
  }
  return out;
}

function attestationsFor(plan) {
  const out = [];
  for (const scope of plan.scopes) {
    for (const area of VERIFICATION_DOSSIER_AREAS) {
      out.push({
        attestationId: `att:${scope.scopeId}:${area}`,
        reviewerId: 'vendor-reviewer-w647',
        reviewerName: SENTINELS.attestationName,
        vendorId: 'independent-vendor-w647',
        independent: true,
        cleanContext: true,
        scopeId: scope.scopeId,
        area,
        ...binding(),
        verdict: 'approved',
        attestedAt: T_ATTEST,
        signature: SENTINELS.signature,
        evidenceRefs: [evidenceId(scope.scopeId, area)],
        assignmentRef: SENTINELS.assignmentRef,
        notes: SENTINELS.attestationNotes,
      });
    }
  }
  return out;
}

function lowDefect() {
  return {
    defectId: 'defect-w647-low',
    severity: 'low',
    status: 'open',
    scopeId: null,
    area: null,
    title: SENTINELS.defectTitle,
    evidenceRefs: [`defect:${SENTINELS.evidenceRef}`],
  };
}

function lowFinding() {
  return {
    findingId: 'finding-w647-low',
    severity: 'low',
    scopeId: null,
    area: 'recovery',
    title: SENTINELS.findingTitle,
    recheck: null,
  };
}

function priorGateGo() {
  return {
    gateId: 'gate-w647-go',
    verdict: 'GO',
    scopeId: '*',
    reason: SENTINELS.gateReason,
  };
}

function makeDossierInput(overrides = {}, plan = makePlan()) {
  const bundle = {
    schema: V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA,
    version: V7_QUALIFICATION_DOSSIER_INPUT_VERSION,
    plan,
    candidate: makeCandidate(),
    evidence: evidenceFor(plan),
    attestations: attestationsFor(plan),
    defects: [lowDefect()],
    priorFindings: [lowFinding()],
    priorGates: [priorGateGo()],
    ...overrides,
  };
  bundle.digest = digestV7QualificationDossierInput(bundle);
  return bundle;
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)');
  return db;
}

function seedDossierRow(db, valueJson) {
  db.prepare(
    'INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?) '
    + 'ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at',
  ).run(V7_QUALIFICATION_DOSSIER_STATE_KEY, valueJson, NOW_ISO);
}

function workforceSnapshot(db) {
  return db.prepare('SELECT key, value_json, updated_at FROM workforce_settings ORDER BY key').all();
}

function readAt(db, now = T_NOW) {
  return createV7QualificationEvidenceReader({ db, now: () => now })();
}

function readRaw(rawText) {
  const db = makeDb();
  seedDossierRow(db, rawText);
  return { db, before: JSON.stringify(workforceSnapshot(db)), bundle: readAt(db) };
}

// ===========================================================================
// T1 — scanner: valid JSON is never rejected
// ===========================================================================
test('W647-O1 scanner: valid JSON of every shape stays ok — escaped member names, nested containers, JSON-looking strings and deterministic generated values', () => {
  const valid = [
    'null', 'true', 'false', '0', '-0', '1', '-12.5', '1e10', '1E-3', '-0.25e+2', '"text"', '[]', '{}',
    '{"a":1}',
    ' { "a" : [ 1 , 2 , { "b" : null } ] } ',
    '{"":0}',
    '{"a":"quote \\" and \\\\ slash \\/ and \\b\\f\\n\\r\\t"}',
    '{"\\u0070lan":1}',
    '{"a":"{\\"b\\":1,\\"b\\":2}"}',
    '{"a":"plan plan \\"plan\\":1"}',
    '{"a":-0,"b":0.5,"c":-1.25e+10,"d":1E-3}',
    '[true,false,null,{},[],"x"]',
    '{"a":1e400}',
    '{"a":[],"b":{},"c":"","d":[[]]}',
    '{"a":{"b":{"c":{"d":1}}}}',
  ];
  for (const text of valid) assert.equal(scanV7QualificationDossierInputJson(text), 'ok', JSON.stringify(text));

  // Deterministic generated values: JSON.stringify can never escape into a
  // duplicate member name, so every generated valid document must be 'ok'.
  let state = 0x64701;
  const rnd = (bound) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % bound;
  };
  const keyPool = ['a', 'b', 'c', '__proto__', 'constructor', 'x-y', 'é', '\\u0061', '😀', 'plan'];
  const makeValue = (depth) => {
    const t = rnd(depth > 3 ? 4 : 6);
    if (t === 0) return null;
    if (t === 1) return rnd(2) === 0;
    if (t === 2) return [-1e6, -1, 0, 1, 1.5, 1e21, 1e-7][rnd(7)];
    if (t === 3) return ['', 'a', 'quote"', 'back\\', '\n\t', 'é😀', '{"a":1,"a":2}', 'x\u0000y'][rnd(8)];
    if (t === 4) {
      const arr = [];
      const len = rnd(4);
      for (let i = 0; i < len; i += 1) arr.push(makeValue(depth + 1));
      return arr;
    }
    const obj = {};
    const len = rnd(5);
    for (let i = 0; i < len; i += 1) obj[`${keyPool[rnd(keyPool.length)]}_${i}`] = makeValue(depth + 1);
    return obj;
  };
  for (let k = 0; k < 2000; k += 1) {
    const text = JSON.stringify(makeValue(0));
    assert.equal(scanV7QualificationDossierInputJson(text), 'ok', `generated valid JSON #${k}`);
  }
});

// ===========================================================================
// T2 — scanner: duplicate detection at any depth + malformed separation
// ===========================================================================
test('W647-O1 scanner: duplicate member names at any depth, escaped/unicode-equivalent names and __proto__ are duplicate; invalid JSON stays malformed', () => {
  const duplicates = [
    ['top-level repeat, different values', '{"a":1,"a":2}'],
    ['top-level repeat, same values', '{"a":1,"a":1}'],
    ['nested object repeat', '{"a":{"b":1,"b":2}}'],
    ['deeply nested repeat', '{"a":{"b":{"c":1,"c":2}}}'],
    ['array element object repeat', '{"a":[{"b":1},{"c":1,"c":2}]}'],
    ['array nested repeat', '[{"x":1,"x":2}]'],
    ['escaped first name', '{"\\u0061":1,"a":2}'],
    ['escaped second name', '{"a":1,"\\u0061":2}'],
    ['escaped plan name', '{"\\u0070lan":1,"plan":2}'],
    ['escaped newline equivalence', '{"a\\nb":1,"a\\u000ab":2}'],
    ['escaped surrogate pair equivalence', '{"\\ud83d\\ude00":1,"😀":2}'],
    ['literal surrogate pair first', '{"😀":1,"\\ud83d\\ude00":2}'],
    ['empty string member repeat', '{"":1,"":2}'],
    ['__proto__ repeat', '{"__proto__":1,"__proto__":2}'],
    ['constructor repeat', '{"constructor":1,"constructor":2}'],
    ['repeat with whitespace', '{ "a" : 1 , "a" : 2 }'],
    ['repeat after nested array', '{"a":[1,2,{"b":3}],"a":4}'],
  ];
  for (const [label, text] of duplicates) {
    assert.equal(scanV7QualificationDossierInputJson(text), 'duplicate', label);
  }

  const malformed = [
    ['empty', ''],
    ['whitespace only', '   '],
    ['truncated object', '{"a":1'],
    ['truncated string', '{"a":"unterminated}'],
    ['trailing comma object', '{"a":1,}'],
    ['trailing comma array', '[1,]'],
    ['trailing data', '{"a":1} {"b":2}'],
    ['leading zero number', '{"a":01}'],
    ['number without fraction digits', '{"a":1.}'],
    ['number without integer digits', '{"a":.5}'],
    ['plus sign number', '{"a":+1}'],
    ['exponent without digits', '{"a":1e}'],
    ['bad literal', '{"a":tru}'],
    ['NaN is not JSON', '{"a":NaN}'],
    ['bad escape', '{"a":"bad\\x"}'],
    ['short unicode escape', '{"a":"bad\\u12"}'],
    ['raw control character in string', '{"a":"raw\nnewline"}'],
    ['missing colon', '{"a" 1}'],
    ['missing comma', '{"a":1 "b":2}'],
    ['root garbage', 'W647-not-json'],
    ['duplicates AND trailing comma', '{"a":1,"a":2,}'],
    ['duplicates AND truncation', '{"a":1,"a":2'],
    ['duplicates AND trailing data', '{"a":1,"a":2} trailing'],
    ['duplicate-looking member after malformed value', '{"a":bad,"a":1}'],
  ];
  for (const [label, text] of malformed) {
    assert.equal(scanV7QualificationDossierInputJson(text), 'malformed', label);
  }
  assert.equal(scanV7QualificationDossierInputJson(undefined), 'malformed');
  assert.equal(scanV7QualificationDossierInputJson(null), 'malformed');
  assert.equal(scanV7QualificationDossierInputJson(42), 'malformed');

  // JSON-like duplicate member syntax inside a string value is data, not a
  // duplicate member name.
  assert.equal(scanV7QualificationDossierInputJson('{"a":"{\\"a\\":1,\\"a\\":2}"}'), 'ok');
});

// ===========================================================================
// T3 — reader: duplicate members fail closed before schema/digest/evaluation
// ===========================================================================
test('W647-O1 reader: duplicate raw member names anywhere fail closed as blocked/unwired/report:null with fixed input_duplicate_member and no echo, repair or prototype pollution', () => {
  const go = makeDossierInput();
  const text = JSON.stringify(go);
  const control = readRaw(text).bundle;
  assert.equal(control.verificationDossier.wired, true, 'control valid bundle is wired');
  assert.equal(control.verificationDossier.status, 'pass', 'control valid bundle passes');
  assert.equal(control.verificationDossier.corruptionReason, null);
  assertSanitized(control, 'valid control');

  const weakPlan = { ...go.plan, requiredAreas: go.plan.requiredAreas.slice(0, 2) };
  const scopeId = go.plan.scopes[0].scopeId;
  const checkId = go.evidence[0].checks[0].checkId;
  const evidenceIdValue = go.evidence[0].evidenceId;
  const wrongDigest = `sha256:${'0'.repeat(64)}`;

  const duplicates = [
    ['top-level plan duplicated, valid sealed plan last', text.replace('"plan":', `"plan":${JSON.stringify(weakPlan)},"plan":`)],
    ['top-level schema duplicated', text.replace(
      `"schema":${JSON.stringify(V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA)}`,
      `"schema":"shall.wrong.v1","schema":${JSON.stringify(V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA)}`,
    )],
    ['top-level digest duplicated, valid last', text.replace(
      `"digest":${JSON.stringify(go.digest)}`,
      `"digest":${JSON.stringify(wrongDigest)},"digest":${JSON.stringify(go.digest)}`,
    )],
    ['escaped duplicate member name (\\u0070lan + plan)', text.replace('"plan":', `"plan":${JSON.stringify(weakPlan)},"\\u0070lan":`)],
    ['escaped duplicate member name (plan + pla\\u006e)', text.replace('"plan":', `"plan":${JSON.stringify(weakPlan)},"pla\\u006e":`)],
    ['duplicate nested member in plan.scopes[0]', text.replace(
      `"scopeId":${JSON.stringify(scopeId)}`,
      `"scopeId":${JSON.stringify(scopeId)},"scopeId":${JSON.stringify(scopeId)}`,
    )],
    ['duplicate nested member in evidence[0].checks[0]', text.replace(
      `"checkId":${JSON.stringify(checkId)}`,
      `"checkId":${JSON.stringify(checkId)},"checkId":${JSON.stringify(checkId)}`,
    )],
    ['duplicate member inside an array element object', text.replace(
      `"evidenceId":${JSON.stringify(evidenceIdValue)}`,
      `"evidenceId":${JSON.stringify(evidenceIdValue)},"evidenceId":${JSON.stringify(evidenceIdValue)}`,
    )],
    ['duplicate __proto__ member names', text.replace(
      '"candidate":{',
      '"candidate":{"__proto__":{"polluted":true},"__proto__":{"polluted":false},',
    )],
    ['duplicate arbitrary sentinel member names', text.replace(
      '"candidate":{',
      '"candidate":{"W647_DUPKEY_SENTINEL":"W647_DUPVAL_SENTINEL","W647_DUPKEY_SENTINEL":"W647_DUPVAL_SENTINEL",',
    )],
  ];

  for (const [label, raw] of duplicates) {
    assert.notEqual(raw, text, `${label}: fixture really changed the raw text`);
    assert.doesNotThrow(() => JSON.parse(raw), `${label}: raw text is well-formed JSON (JSON.parse last-wins would succeed)`);
    const { db, before, bundle } = readRaw(raw);
    const vd = bundle.verificationDossier;
    const core = bundle.cores.find((entry) => entry.id === 'verificationDossier');
    assert.equal(bundle.status, 'blocked', label);
    assert.equal(vd.wired, false, label);
    assert.equal(vd.status, 'blocked', label);
    assert.equal(vd.report, null, label);
    assert.equal(vd.reportStatus, null, label);
    assert.equal(vd.verdict, null, label);
    assert.equal(vd.corruptionReason, 'input_duplicate_member', label);
    assert.equal(vd.evaluationErrorCode, null, label);
    assert.deepEqual(vd.statusReasons, ['verification_dossier_unreadable'], label);
    assert.equal(vd.source.statePresent, true, label);
    assert.equal(vd.source.inputDigest, null, label);
    assert.equal(vd.source.inputIntegrityVerified, false, label);
    assert.equal(core.wired, false, label);
    assert.equal(core.status, 'blocked', label);
    assert.equal(core.corruptionReason, 'input_duplicate_member', label);
    assert.equal(core.reportDigest, null, label);
    assert.equal(core.verdict, null, label);
    const serialized = JSON.stringify(bundle);
    assert.equal(serialized.includes(raw), false, `${label}: raw persisted text is not echoed`);
    assert.equal(serialized.includes('W647_DUPKEY_SENTINEL'), false, `${label}: duplicate member name is not echoed`);
    assert.equal(serialized.includes('W647_DUPVAL_SENTINEL'), false, `${label}: duplicate member value is not echoed`);
    assert.equal(serialized.includes('shall.wrong.v1'), false, `${label}: raw member value is not echoed`);
    assertSanitized(bundle, label);
    assert.equal(JSON.stringify(workforceSnapshot(db)), before, `${label}: row is left byte-identical`);
    assert.deepEqual(readAt(db), bundle, `${label}: deterministic`);
    assert.equal(Object.prototype.polluted, undefined, `${label}: no global prototype pollution`);
  }

  // The duplicate scan is not a general refusal: the untouched and a
  // duplicate-free re-serialized bundle both still evaluate to pass.
  for (const raw of [text, JSON.stringify(JSON.parse(text))]) {
    const bundle = readRaw(raw).bundle;
    assert.equal(bundle.verificationDossier.wired, true);
    assert.equal(bundle.verificationDossier.status, 'pass');
  }
});

// ===========================================================================
// T4 — malformed stays input_parse; escaped duplicate-free names still work
// ===========================================================================
test('W647-O1 reader: malformed JSON (even with duplicate-looking members) stays input_parse, while duplicate-free escaped member names and JSON-looking string values still evaluate', () => {
  const go = makeDossierInput();
  const text = JSON.stringify(go);

  const malformed = [
    ['truncated JSON', text.slice(0, -7)],
    ['truncated duplicate-member JSON', '{"a":1,"a":2'],
    ['duplicate members plus trailing comma', `${text.slice(0, -1)},"plan":{},"plan":{},}`],
    ['duplicate members plus trailing garbage', '{"a":1,"a":2} trailing'],
    ['malformed value between duplicate-looking names', '{"a":bad,"a":1}'],
    ['empty string', ''],
    ['invalid JSON that repeats a valid key name', `{"plan":bad,"plan":1}`],
  ];

  for (const [label, raw] of malformed) {
    const { db, before, bundle } = readRaw(raw);
    const vd = bundle.verificationDossier;
    assert.equal(bundle.status, 'blocked', label);
    assert.equal(vd.wired, false, label);
    assert.equal(vd.status, 'blocked', label);
    assert.equal(vd.report, null, label);
    assert.equal(vd.corruptionReason, 'input_parse', label);
    assert.equal(vd.evaluationErrorCode, null, label);
    assert.equal(vd.source.statePresent, true, label);
    assert.equal(vd.source.inputIntegrityVerified, false, label);
    assert.deepEqual(vd.statusReasons, ['verification_dossier_unreadable'], label);
    assert.equal(JSON.stringify(bundle).includes(raw) && raw.length > 0, false, `${label}: malformed raw text is not echoed`);
    assert.equal(JSON.stringify(workforceSnapshot(db)), before, `${label}: row is left byte-identical`);
    assert.deepEqual(readAt(db), bundle, `${label}: deterministic`);
  }

  // Escaped (but not duplicated) top-level member names are ordinary JSON:
  // the scan decodes them, finds no duplicate, and JSON.parse resolves them.
  const escapedNamesText = text
    .replace('"schema":', '"\\u0073chema":')
    .replace('"plan":', '"\\u0070lan":');
  assert.notEqual(escapedNamesText, text);
  const escapedControl = readRaw(escapedNamesText).bundle;
  assert.equal(escapedControl.verificationDossier.wired, true, 'single escaped member names are not duplicates');
  assert.equal(escapedControl.verificationDossier.status, 'pass');
  assert.equal(escapedControl.verificationDossier.corruptionReason, null);
  assertSanitized(escapedControl, 'escaped-name valid control');

  // A JSON-looking string value containing duplicate member syntax is data,
  // not a duplicate member of the envelope.
  const labelWithJson = '{"a":1,"a":2}';
  const stringValueBundle = makeDossierInput({
    candidate: { ...makeCandidate(), label: labelWithJson },
  });
  const stringValueControl = readRaw(JSON.stringify(stringValueBundle)).bundle;
  assert.equal(stringValueControl.verificationDossier.wired, true, 'duplicate-looking string content is not rejected');
  assert.equal(stringValueControl.verificationDossier.status, 'pass');
});

// ===========================================================================
// T5 — static contract: scan runs before JSON.parse inside the dossier reader
// ===========================================================================
test('W647-O1 static contract: the duplicate-member scan runs on the exact row text before JSON.parse and only fixed safe tokens reach corruptionReason', () => {
  const scanCall = 'scanV7QualificationDossierInputJson(row.value_json)';
  const scanAt = WIRING_SOURCE.indexOf(scanCall);
  const parseAt = WIRING_SOURCE.indexOf('JSON.parse(row.value_json)');
  assert.ok(scanAt > 0, 'dossier reader scans the exact persisted row text');
  assert.ok(parseAt > scanAt, 'scan happens before JSON.parse');
  assert.ok(WIRING_SOURCE.includes("blocked(present, 'input_duplicate_member', 'verification_dossier_unreadable')"));
  assert.ok(WIRING_SOURCE.includes("blocked(present, 'input_parse', 'verification_dossier_unreadable')"),
    'malformed text keeps the existing input_parse reason');

  assert.equal(typeof scanV7QualificationDossierInputJson, 'function');
  for (const text of ['{"a":1}', '{bad', '{"a":1,"a":2}']) {
    assert.ok(['ok', 'duplicate', 'malformed'].includes(scanV7QualificationDossierInputJson(text)));
  }
});
