#!/usr/bin/env node
// Stuck/superseded run audit for THIS repository only. It can select only
// Shall `ci` / `security` workflow runs; `release-candidate`, any deploy-like
// workflow and every other repository are outside the allowlist by design.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ALLOWED_REPOSITORY = 'mshall/shall-control-center';
export const ALLOWED_WORKFLOW_NAMES = Object.freeze(['ci', 'security']);
export const ACTIVE_STATUSES = Object.freeze(['queued', 'in_progress', 'waiting', 'pending', 'requested']);
export const DEFAULT_THRESHOLDS = Object.freeze({ queuedMinutes: 20, runningMinutes: 35 });

export function isAllowedAuditRepository(repo) {
  return repo === ALLOWED_REPOSITORY;
}

export function workflowAllowed(run) {
  const name = String(run?.workflowName ?? run?.name ?? '').trim().toLowerCase();
  const file = String(run?.path ?? '').toLowerCase();
  const nameOk = ALLOWED_WORKFLOW_NAMES.includes(name);
  const fileOk = !file || ALLOWED_WORKFLOW_NAMES.some((w) => file === `.github/workflows/${w}.yml` || file.endsWith(`/${w}.yml`));
  return nameOk && fileOk && !/release|deploy/.test(name);
}

/**
 * Pure classification. Input is the GitHub REST run shape.
 * - only active Shall ci/security runs are eligible;
 * - a newer active run for the same workflow/branch/event supersedes older ones;
 * - queued/requested runs older than queuedMinutes and in-progress runs older
 *   than runningMinutes are stale;
 * - release/deploy workflows are never returned.
 */
export function classifyActiveRuns(runs, {
  now = Date.now(), queuedMinutes = DEFAULT_THRESHOLDS.queuedMinutes,
  runningMinutes = DEFAULT_THRESHOLDS.runningMinutes, excludeRunId = null,
} = {}) {
  const active = (Array.isArray(runs) ? runs : []).filter((run) => {
    if (!run || run.id === undefined || run.id === null) return false;
    if (excludeRunId !== null && excludeRunId !== undefined && String(run.id) === String(excludeRunId)) return false;
    return ACTIVE_STATUSES.includes(String(run.status || '').toLowerCase()) && workflowAllowed(run);
  }).map((run) => ({
    run,
    id: run.id,
    workflowName: String(run.workflowName ?? run.name ?? '').trim().toLowerCase(),
    branch: String(run.head_branch ?? run.headBranch ?? '').trim(),
    event: String(run.event ?? '').trim(),
    createdMs: Date.parse(run.created_at ?? run.createdAt ?? ''),
  }));
  const cancel = [];
  const keep = [];
  const groups = new Map();
  for (const item of active) {
    const key = `${item.workflowName}|${item.branch}|${item.event}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  for (const items of groups.values()) {
    items.sort((a, b) => (Number.isFinite(b.createdMs) ? b.createdMs : 0) - (Number.isFinite(a.createdMs) ? a.createdMs : 0) || Number(b.id) - Number(a.id));
    items.forEach((item, index) => {
      const status = String(item.run.status || '').toLowerCase();
      const ageMinutes = Number.isFinite(item.createdMs) ? Math.max(0, (now - item.createdMs) / 60000) : null;
      let reason = null;
      if (index > 0) reason = `superseded-by-run-${items[0].id}`;
      else if (ageMinutes !== null && status === 'in_progress' && ageMinutes > runningMinutes) reason = `stale-in-progress-${Math.floor(ageMinutes)}m`;
      else if (ageMinutes !== null && ['queued', 'waiting', 'pending', 'requested'].includes(status) && ageMinutes > queuedMinutes) reason = `stale-queued-${Math.floor(ageMinutes)}m`;
      const record = {
        id: item.id, workflowName: item.workflowName, branch: item.branch, event: item.event,
        status, createdAt: item.run.created_at ?? item.run.createdAt ?? null, ageMinutes: ageMinutes === null ? null : Math.floor(ageMinutes), reason,
      };
      if (reason) cancel.push(record); else keep.push(record);
    });
  }
  cancel.sort((a, b) => Number(a.id) - Number(b.id));
  return { cancel, keep, checked: active.length };
}

async function fetchAllActiveRuns({ token, repo, fetchImpl = fetch }) {
  const runs = [];
  for (let page = 1; page <= 5; page += 1) {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}/actions/runs?per_page=100&page=${page}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'shall-ci-hygiene/1' },
    });
    if (!res.ok) throw new Error(`GitHub runs list failed: HTTP ${res.status}`);
    const body = await res.json();
    const pageRuns = Array.isArray(body.workflow_runs) ? body.workflow_runs : [];
    runs.push(...pageRuns);
    if (pageRuns.length < 100) break;
  }
  return runs;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY || '';
  if (!isAllowedAuditRepository(repo)) {
    console.error(`[stale-run-audit] refused: repository ${JSON.stringify(repo)} is not ${ALLOWED_REPOSITORY}`);
    process.exit(2);
  }
  if (!token) { console.error('[stale-run-audit] GITHUB_TOKEN is required'); process.exit(2); }
  const apply = /^(1|true)$/i.test(process.env.STALE_RUN_APPLY || '');
  const impl = fetch;
  try {
    const runs = await fetchAllActiveRuns({ token, repo, fetchImpl: impl });
    const thresholds = {
      queuedMinutes: Number(process.env.CI_STALE_QUEUED_MINUTES) > 0 ? Number(process.env.CI_STALE_QUEUED_MINUTES) : DEFAULT_THRESHOLDS.queuedMinutes,
      runningMinutes: Number(process.env.CI_STALE_RUNNING_MINUTES) > 0 ? Number(process.env.CI_STALE_RUNNING_MINUTES) : DEFAULT_THRESHOLDS.runningMinutes,
    };
    const plan = classifyActiveRuns(runs, {
      now: Date.now(), ...thresholds, excludeRunId: process.env.EXCLUDE_RUN_ID || null,
    });
    const cancelled = [];
    if (apply) {
      for (const item of plan.cancel) {
        try {
          const res = await fetchImpl(`https://api.github.com/repos/${repo}/actions/runs/${item.id}/cancel`, {
            method: 'POST',
            headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'shall-ci-hygiene/1' },
          });
          cancelled.push({ id: item.id, workflowName: item.workflowName, reason: item.reason, ok: res.ok || res.status === 409, status: res.status });
        } catch (error) {
          cancelled.push({ id: item.id, workflowName: item.workflowName, reason: item.reason, ok: false, error: error.message });
        }
      }
    }
    const summary = { schema: 'shall.stale-run-audit.v1', repo, apply, checked: plan.checked, cancel: plan.cancel, keep: plan.keep, cancelled };
    console.log(JSON.stringify(summary));
    if (process.env.GITHUB_STEP_SUMMARY) {
      const { appendFileSync } = await import('node:fs');
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Superseded/stale run audit\n\nrepo: \`${repo}\` · apply: ${apply} · active checked: ${plan.checked} · selected: ${plan.cancel.length} · cancelled: ${cancelled.filter((c) => c.ok).length}\n\n`);
    }
  } catch (error) {
    console.error(`[stale-run-audit] failed: ${error.message}`);
    process.exit(1);
  }
}
