// W837 — synthetic token-accounting fixture for the real-route live Chromium
// evidence of the Outcome Economics "Token accounting" card.
//
// Seeds three synthetic projects on a real createApp runtime's SQLite DB:
//
//   populated  measured (4) / estimated (2) / unavailable (3) in-window rows,
//              all three unavailable rows carry no token counts (two are
//              cost_class unavailable; one is actual_billed with an amount
//              but null counts); plus two out-of-window rows so the window
//              and exclusion counts are real.
//   empty      zero resource_usage rows at all (the honest empty state).
//   many       1200 measured rows inside the default 30-day window — bounded
//              proof that the live view shows all 1,200 (no LIMIT-1000 cut).
//
// Usage rows are written through the app-owned OutcomeEconomicsService
// (runtime.outcomeEconomics.recordUsage), i.e. the same validation and insert
// path the owner UI uses. Projects use the minimal SQL shape the W833 route
// test already uses (workspace = runtime.bootstrap.workspaceId).
//
// Everything here is synthetic test data. No production data, no provider
// API, no invoice, no credential, no network.

export const W837_PROJECT_IDS = Object.freeze({
  populated: 'p_w837_token_live_populated',
  empty: 'p_w837_token_live_empty',
  many: 'p_w837_token_live_many',
});

export const W837_PROJECT_NAMES = Object.freeze({
  populated: 'W837 Token Live Populated',
  empty: 'W837 Token Live Empty',
  many: 'W837 Token Live 1200',
});

export const W837_MANY_ROWS = 1200;
export const W837_WINDOW_DAYS = 30;

const DAY_MS = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();

/**
 * Seed the W837 token accounting live fixture.
 *
 * @param {{db: any, bootstrap: {workspaceId: string}, outcomeEconomics: any}} runtime
 * @param {{now: number}} options explicit clock (same instant as createApp v7Now)
 * @returns all synthetic project ids plus the expected in-window aggregates
 */
export function seedTokenAccountingLiveFixture(runtime, { now }) {
  const db = runtime.db;
  const workspaceId = runtime.bootstrap.workspaceId;
  const { populated, empty, many } = W837_PROJECT_IDS;

  const insertProject = db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)');
  insertProject.run(populated, workspaceId, W837_PROJECT_NAMES.populated, 'greenfield', 'active');
  insertProject.run(empty, workspaceId, W837_PROJECT_NAMES.empty, 'greenfield', 'active');
  insertProject.run(many, workspaceId, W837_PROJECT_NAMES.many, 'greenfield', 'active');

  const recordUsage = (row) => runtime.outcomeEconomics.recordUsage({
    projectId: row.projectId,
    provider: row.provider ?? null,
    model: row.model ?? null,
    role: row.role ?? null,
    taskType: row.taskType ?? null,
    costClass: row.costClass,
    amountUsd: row.amountUsd,
    tokensInput: row.tokensInput ?? null,
    tokensOutput: row.tokensOutput ?? null,
    durationMs: row.durationMs ?? null,
    retryCount: row.retryCount ?? 0,
    evidence: row.evidence,
    recordedAt: row.recordedAt,
  });

  // ── populated project: measured 4 / estimated 2 / unavailable 3 ─────────
  const measuredRows = [
    { provider: 'openai', model: 'gpt-x', role: 'worker', taskType: 'implementation', costClass: 'actual_billed',
      amountUsd: 0.01, tokensInput: 1000, tokensOutput: 500, durationMs: 2000, retryCount: 0, recordedAt: iso(now - 2 * DAY_MS) },
    { provider: 'openai', model: 'gpt-x', role: 'worker', taskType: 'implementation', costClass: 'actual_billed',
      amountUsd: 0.02, tokensInput: 2000, tokensOutput: 1000, durationMs: 3000, retryCount: 1, recordedAt: iso(now - 2 * DAY_MS + 300_000) },
    { provider: 'anthropic', model: 'claude-x', role: 'reviewer', taskType: 'review', costClass: 'actual_billed',
      amountUsd: 0.001, tokensInput: 10, tokensOutput: 5, durationMs: 500, retryCount: 0, recordedAt: iso(now - 5 * DAY_MS) },
    { provider: 'anthropic', model: 'claude-x', role: 'reviewer', taskType: 'review', costClass: 'actual_billed',
      amountUsd: 0.002, tokensInput: 100, tokensOutput: 50, durationMs: 700, retryCount: 0, recordedAt: iso(now - 5 * DAY_MS + 300_000) },
  ];
  const estimatedRows = [
    { provider: 'ollama', model: 'llama', role: 'worker', taskType: 'implementation', costClass: 'local_estimated',
      amountUsd: 0, tokensInput: 4000, tokensOutput: 200, durationMs: 4000, retryCount: 0, recordedAt: iso(now - 3 * DAY_MS) },
    { provider: 'ollama', model: 'llama', role: 'worker', taskType: 'implementation', costClass: 'local_estimated',
      amountUsd: 0, tokensInput: 1000, tokensOutput: 200, durationMs: 1000, retryCount: 0, recordedAt: iso(now - 10 * DAY_MS) },
  ];
  const unavailableRows = [
    // cost_class unavailable, no counts, no provider/model -> unattributed group.
    { costClass: 'unavailable', amountUsd: null, recordedAt: iso(now - 4 * DAY_MS) },
    // cost_class unavailable, no counts, no provider/model.
    { costClass: 'unavailable', amountUsd: null, recordedAt: iso(now - 4 * DAY_MS + 60_000) },
    // actual_billed with an amount but NO token counts -> provenance unavailable.
    { provider: 'openai', model: 'gpt-x', costClass: 'actual_billed', amountUsd: 0.5, recordedAt: iso(now - 6 * DAY_MS) },
  ];
  const outOfWindowRows = [
    { provider: 'openai', model: 'gpt-x', costClass: 'actual_billed', amountUsd: 9.99, tokensInput: 9999, tokensOutput: 1,
      recordedAt: iso(now - 40 * DAY_MS) },
    { provider: 'ollama', model: 'llama', costClass: 'local_estimated', amountUsd: 0, tokensInput: 8888, tokensOutput: 1,
      recordedAt: iso(now - 45 * DAY_MS) },
  ];

  let seq = 0;
  for (const [kind, rows] of [['measured', measuredRows], ['estimated', estimatedRows], ['unavailable', unavailableRows], ['out_of_window', outOfWindowRows]]) {
    for (const row of rows) {
      seq += 1;
      recordUsage({
        ...row, projectId: populated,
        evidence: `W837 synthetic ${kind} resource_usage row #${seq} (fixture, not real usage)`,
      });
    }
  }

  // ── many project: 1200 bounded rows, same UTC day, inside the window ─────
  // Anchor at 00:00 UTC two days ago so every row is in-window and in ONE
  // UTC-day group (byPeriod should show exactly one 1,200-record row).
  const dayFloor = Math.floor(now / DAY_MS) * DAY_MS;
  const manyBase = dayFloor - 2 * DAY_MS;
  db.exec('BEGIN');
  try {
    for (let i = 0; i < W837_MANY_ROWS; i += 1) {
      recordUsage({
        projectId: many,
        provider: i % 2 === 0 ? 'openai' : 'anthropic',
        model: 'many-model',
        role: 'worker',
        taskType: 'implementation',
        costClass: 'actual_billed',
        amountUsd: 0.001,
        tokensInput: 1,
        tokensOutput: 2,
        durationMs: 1000,
        retryCount: 0,
        evidence: `W837 synthetic many resource_usage row #${i + 1} (fixture, not real usage)`,
        recordedAt: iso(manyBase + i * 1000),
      });
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  const countRows = (projectId) => db.prepare('SELECT COUNT(*) AS n FROM resource_usage WHERE project_id = ?').get(projectId).n;

  return {
    workspaceId,
    now,
    windowDays: W837_WINDOW_DAYS,
    projects: {
      populated: { id: populated, name: W837_PROJECT_NAMES.populated, resourceUsageRows: countRows(populated) },
      empty: { id: empty, name: W837_PROJECT_NAMES.empty, resourceUsageRows: countRows(empty) },
      many: { id: many, name: W837_PROJECT_NAMES.many, resourceUsageRows: countRows(many) },
    },
    expected: {
      populated: {
        totalRows: 11,
        usableRows: 11,
        invalidRows: 0,
        totalRowsInWindow: 9,
        includedRows: 9,
        rowsOutsideWindow: 2,
        recordsWithCounts: 6,
        recordsWithoutTokenCounts: 3,
        provenance: { measured: 4, estimated: 2, unavailable: 3 },
        measured: { records: 4, inputTokens: 3110, outputTokens: 1555, totalTokens: 4665 },
        estimated: { records: 2, inputTokens: 5000, outputTokens: 400, totalTokens: 5400 },
        combined: { records: 9, inputTokens: 8110, outputTokens: 1955, totalTokens: 10065, recordsWithoutTokenCounts: 3 },
      },
      empty: {
        totalRows: 0, totalRowsInWindow: 0, includedRows: 0, recordsWithCounts: 0, recordsWithoutTokenCounts: 0,
      },
      many: {
        totalRows: 1200,
        usableRows: 1200,
        invalidRows: 0,
        totalRowsInWindow: 1200,
        includedRows: 1200,
        rowsOutsideWindow: 0,
        recordsWithCounts: 1200,
        recordsWithoutTokenCounts: 0,
        provenance: { measured: 1200, estimated: 0, unavailable: 0 },
        measured: { records: 1200, inputTokens: 1200, outputTokens: 2400, totalTokens: 3600 },
        combined: { records: 1200, inputTokens: 1200, outputTokens: 2400, totalTokens: 3600, recordsWithoutTokenCounts: 0 },
      },
    },
    // Additive-only provenance fields in the response contract that this live
    // smoke compares against the DOM.
    contract: {
      apiSchema: 'shall.tokenAccounting.api.v1',
      route: '/api/v1/outcome-economics/token-accounting',
      query: '?projectId=<selected project id> (the UI sends only projectId; windowDays defaults to 30)',
      cacheControl: 'no-store',
      method: 'GET',
      envelopeKeys: ['ok', 'schema', 'view'],
    },
  };
}
