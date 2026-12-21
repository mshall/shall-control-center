import React, { useEffect, useMemo, useState } from 'react';

const STATUS_META = {
  done: { label: 'Done', symbol: '✓' },
  in_progress: { label: 'In Progress', symbol: '●' },
  active: { label: 'In Progress', symbol: '●' },
  blocked: { label: 'Blocked', symbol: '■' },
  pending: { label: 'Pending', symbol: '○' },
  action_required: { label: 'Action Required From Me', symbol: '◆' },
};

const TIMELINE_CSS = `
.shall-timeline {
  --tl-on: #38BDF8;
  --tl-on-bg: #E0F2FE;
  --tl-on-fg: #075985;
  --tl-done: #22C55E;
  --tl-done-bg: #DCFCE7;
  --tl-done-fg: #166534;
  --tl-blocked: #EF4444;
  --tl-blocked-bg: #FEE2E2;
  --tl-blocked-fg: #991B1B;
  --tl-pending: #9CA3AF;
  --tl-pending-bg: #F3F4F6;
  --tl-pending-fg: #374151;
  --tl-action: #F97316;
  --tl-action-bg: #FFEDD5;
  --tl-action-fg: #9A3412;
  max-width: 1120px;
  margin: 30px auto 0;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 24px;
  overflow: hidden;
  color: var(--text);
}
[data-theme="dark"] .shall-timeline {
  --tl-on-bg: #0C2B3D; --tl-on-fg: #B9E6FF;
  --tl-done-bg: #0D2A1B; --tl-done-fg: #B8F4CD;
  --tl-blocked-bg: #331315; --tl-blocked-fg: #FFC7C7;
  --tl-pending-bg: #25272B; --tl-pending-fg: #D9DEE7;
  --tl-action-bg: #3A2212; --tl-action-fg: #FFD3B0;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) .shall-timeline {
    --tl-on-bg: #0C2B3D; --tl-on-fg: #B9E6FF;
    --tl-done-bg: #0D2A1B; --tl-done-fg: #B8F4CD;
    --tl-blocked-bg: #331315; --tl-blocked-fg: #FFC7C7;
    --tl-pending-bg: #25272B; --tl-pending-fg: #D9DEE7;
    --tl-action-bg: #3A2212; --tl-action-fg: #FFD3B0;
  }
}
.shall-timeline * { box-sizing: border-box; }
.shall-timeline__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 18px;
  padding: 20px 22px 16px;
  border-bottom: 1px solid var(--border);
}
.shall-timeline__eyebrow {
  margin: 0 0 5px;
  color: var(--primary);
  font-size: 10.5px;
  font-weight: 750;
  letter-spacing: 0.14em;
  text-transform: uppercase;
}
.shall-timeline__title {
  margin: 0;
  font-size: 21px;
  line-height: 1.2;
  letter-spacing: -0.035em;
  font-weight: 760;
}
.shall-timeline__sub {
  margin: 5px 0 0;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.45;
  max-width: 60ch;
}
.shall-timeline__tabs {
  display: inline-flex;
  flex: 0 0 auto;
  padding: 3px;
  gap: 3px;
  border: 1px solid var(--border);
  border-radius: 11px;
  background: var(--bg);
}
.shall-timeline__tabs button {
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  font-size: 11.5px;
  font-weight: 650;
  padding: 6px 10px;
  cursor: pointer;
}
.shall-timeline__tabs button[aria-selected="true"] {
  background: var(--primary);
  color: var(--on-primary);
}
.shall-timeline__body { padding: 18px 22px 22px; }
.shall-timeline__summary {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 15px;
}
.shall-timeline__stat {
  flex: 1 1 140px;
  min-width: 125px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg);
}
.shall-timeline__stat-label {
  display: block;
  color: var(--text-muted);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  margin-bottom: 3px;
}
.shall-timeline__stat-value {
  font-size: 20px;
  line-height: 1.1;
  font-weight: 760;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.035em;
}
.shall-timeline__toolbar {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
  margin-bottom: 8px;
}
.shall-timeline__toolbar button {
  border: 1px solid var(--border);
  border-radius: 8px;
  background: transparent;
  color: var(--text-muted);
  padding: 5px 9px;
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.shall-timeline__toolbar button:hover { color: var(--text); border-color: var(--primary); }
.shall-timeline__tree,
.shall-timeline__tree ul {
  list-style: none;
  padding: 0;
  margin: 0;
}
.shall-timeline__tree ul {
  padding-left: 20px;
  border-left: 1px dashed var(--border);
  margin-left: 9px;
}
.shall-timeline__row {
  display: grid;
  grid-template-columns: 22px minmax(210px, 1.1fr) minmax(130px, 0.9fr) auto;
  align-items: center;
  gap: 9px;
  min-height: 45px;
  padding: 5px 0;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 55%, transparent);
}
.shall-timeline__tree li:last-child > .shall-timeline__row { border-bottom-color: transparent; }
.shall-timeline__toggle {
  width: 22px;
  height: 22px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  display: inline-grid;
  place-items: center;
}
.shall-timeline__toggle:hover { background: var(--bg); border-color: var(--border); color: var(--text); }
.shall-timeline__toggle-placeholder { width: 22px; height: 22px; display: block; }
.shall-timeline__name { min-width: 0; }
.shall-timeline__node-title {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  font-weight: 620;
}
.shall-timeline__node-note {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-muted);
  font-size: 10.5px;
  margin-top: 1px;
}
.shall-timeline__root-title { font-size: 13.5px; font-weight: 760; }
.shall-timeline__bar-wrap {
  height: 16px;
  display: flex;
  align-items: center;
  position: relative;
  border-radius: 99px;
  background: color-mix(in srgb, var(--border) 42%, transparent);
}
.shall-timeline__bar {
  display: block;
  height: 10px;
  min-width: 3px;
  border-radius: 99px;
  background: var(--tl-done);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--tl-done) 30%, transparent);
}
.shall-timeline__bar--on { background: var(--tl-on); box-shadow: 0 0 0 1px color-mix(in srgb, var(--tl-on) 30%, transparent); }
.shall-timeline__bar--blocked { background: var(--tl-blocked); box-shadow: 0 0 0 1px color-mix(in srgb, var(--tl-blocked) 30%, transparent); }
.shall-timeline__bar--pending { background: var(--tl-pending); box-shadow: 0 0 0 1px color-mix(in srgb, var(--tl-pending) 30%, transparent); }
.shall-timeline__bar--action { background: var(--tl-action); box-shadow: 0 0 0 1px color-mix(in srgb, var(--tl-action) 30%, transparent); }
.shall-timeline__stats {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 7px;
  white-space: nowrap;
}
.shall-timeline__status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border: 1px solid transparent;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  line-height: 1.4;
}
.shall-timeline__status--done { background: var(--tl-done-bg); color: var(--tl-done-fg); border-color: color-mix(in srgb, var(--tl-done) 55%, transparent); }
.shall-timeline__status--on { background: var(--tl-on-bg); color: var(--tl-on-fg); border-color: color-mix(in srgb, var(--tl-on) 55%, transparent); }
.shall-timeline__status--blocked { background: var(--tl-blocked-bg); color: var(--tl-blocked-fg); border-color: color-mix(in srgb, var(--tl-blocked) 55%, transparent); }
.shall-timeline__status--pending { background: var(--tl-pending-bg); color: var(--tl-pending-fg); border-color: color-mix(in srgb, var(--tl-pending) 55%, transparent); }
.shall-timeline__status--action { background: var(--tl-action-bg); color: var(--tl-action-fg); border-color: color-mix(in srgb, var(--tl-action) 55%, transparent); }
.shall-timeline__duration {
  min-width: 58px;
  text-align: right;
  color: var(--text-muted);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
}
.shall-timeline__report-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.shall-timeline__report-table th {
  text-align: left;
  color: var(--text-muted);
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  font-weight: 750;
  padding: 6px 8px;
  border-bottom: 1px solid var(--border);
}
.shall-timeline__report-table td {
  padding: 9px 8px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 55%, transparent);
  vertical-align: top;
}
.shall-timeline__report-table td:first-child { font-weight: 600; }
.shall-timeline__report-table td.num,
.shall-timeline__report-table th.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.shall-timeline__report-table tfoot td { font-weight: 750; border-top: 1px solid var(--border); border-bottom: 0; }
.shall-timeline__report-note {
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1.5;
  margin: 12px 0 0;
}
.shall-timeline__empty { color: var(--text-muted); font-size: 12px; padding: 20px 2px; }
@media (max-width: 680px) {
  .shall-timeline__head { flex-direction: column; padding: 16px 15px 13px; gap: 11px; }
  .shall-timeline__body { padding: 14px 15px 18px; }
  .shall-timeline__row {
    grid-template-columns: 22px minmax(0, 1fr) auto;
    gap: 6px;
    padding: 9px 0;
  }
  .shall-timeline__bar-wrap { display: none; }
  .shall-timeline__stats { gap: 4px; }
  .shall-timeline__node-note { display: none; }
  .shall-timeline__status { padding: 2px 6px; }
  .shall-timeline__duration { min-width: 46px; }
  .shall-timeline__report-table { display: block; overflow-x: auto; white-space: nowrap; }
  .shall-timeline__report-table td:first-child { white-space: normal; min-width: 170px; }
}
@media (prefers-reduced-motion: no-preference) {
  .shall-timeline__bar { transition: background-color 200ms ease, box-shadow 200ms ease; }
}
`;

function statusKey(status) {
  if (status === 'active' || status === 'in_progress') return 'on';
  if (status === 'blocked') return 'blocked';
  if (status === 'action_required') return 'action';
  if (status === 'pending') return 'pending';
  return 'done';
}

function toTime(value) {
  if (!value) return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

function collectLeaves(nodes, output = []) {
  for (const node of nodes ?? []) {
    if (node.children?.length) collectLeaves(node.children, output);
    else output.push(node);
  }
  return output;
}

function collectGroups(nodes, output = []) {
  for (const node of nodes ?? []) {
    if (node.children?.length) {
      output.push(node.id);
      collectGroups(node.children, output);
    }
  }
  return output;
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  const whole = Math.max(1, Math.round(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  if (minutes > 0) return `${minutes}m ${String(secs).padStart(2, '0')}s`;
  return `${secs}s`;
}

function formatClock(ms) {
  if (ms == null) return '—';
  return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(ms));
}

function formatDay(ms) {
  if (ms == null) return '—';
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(ms));
}

function rollup(node, now) {
  const children = node.children ?? [];
  if (!children.length) {
    const start = toTime(node.startedAt);
    const finished = toTime(node.finishedAt);
    const active = ['in_progress', 'active'].includes(node.status) && !finished;
    const end = finished ?? (active ? now : start);
    return { start, end, seconds: start != null && end != null ? Math.max(0, (end - start) / 1000) : null, leaves: [node] };
  }
  const rolled = children.map((child) => rollup(child, now));
  const starts = rolled.map((r) => r.start).filter((n) => n != null);
  const ends = rolled.map((r) => r.end).filter((n) => n != null);
  const start = starts.length ? Math.min(...starts) : toTime(node.startedAt);
  const end = ends.length ? Math.max(...ends) : toTime(node.finishedAt);
  return {
    start,
    end,
    seconds: rolled.reduce((total, r) => total + (r.seconds ?? 0), 0),
    leaves: rolled.flatMap((r) => r.leaves),
  };
}

function TreeNode({ node, depth, rolled, bounds, collapsed, onToggle }) {
  const children = node.children ?? [];
  const hasChildren = children.length > 0;
  const isCollapsed = collapsed.has(node.id);
  const meta = STATUS_META[node.status] ?? STATUS_META.pending;
  const key = statusKey(node.status);
  const root = depth === 0;
  const width = rolled.start != null && rolled.end != null && bounds.span > 0
    ? Math.max(2.5, ((rolled.end - rolled.start) / bounds.span) * 100)
    : 0;
  const left = rolled.start != null && bounds.span > 0
    ? ((rolled.start - bounds.start) / bounds.span) * 100
    : 0;

  return (
    <li role="treeitem" aria-selected="false" aria-expanded={hasChildren ? !isCollapsed : undefined}>
      <div className="shall-timeline__row">
        {hasChildren ? (
          <button
            type="button"
            className="shall-timeline__toggle"
            aria-label={isCollapsed ? `Expand ${node.title}` : `Collapse ${node.title}`}
            aria-expanded={!isCollapsed}
            onClick={() => onToggle(node.id)}
          >
            {isCollapsed ? '▸' : '▾'}
          </button>
        ) : (
          <span className="shall-timeline__toggle-placeholder" aria-hidden="true" />
        )}
        <div className="shall-timeline__name">
          <span className={`shall-timeline__node-title${root ? ' shall-timeline__root-title' : ''}`}>{node.title}</span>
          {node.note && <span className="shall-timeline__node-note">{node.note}</span>}
        </div>
        <div className="shall-timeline__bar-wrap" aria-hidden="true">
          <span
            className={`shall-timeline__bar shall-timeline__bar--${key}`}
            style={{ marginLeft: `${Math.max(0, Math.min(100, left))}%`, width: `${Math.max(0, Math.min(100 - left, width))}%` }}
          />
        </div>
        <div className="shall-timeline__stats">
          <span className={`shall-timeline__status shall-timeline__status--${key}`}>
            <span aria-hidden="true">{meta.symbol}</span>
            {meta.label}
          </span>
          <span className="shall-timeline__duration">{formatDuration(rolled.seconds)}</span>
        </div>
      </div>
      {hasChildren && !isCollapsed && (
        <ul role="group">
          {children.map((child) => (
            <TreeNode
              key={child.id}
              node={child}
              depth={depth + 1}
              rolled={rollup(child, bounds.now)}
              bounds={bounds}
              collapsed={collapsed}
              onToggle={onToggle}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

export default function Timeline({ tasks = [], title = 'Task tree & time report' }) {
  const [view, setView] = useState('tree');
  const [collapsed, setCollapsed] = useState(() => new Set());
  const leaves = useMemo(() => collectLeaves(tasks), [tasks]);
  const hasLive = leaves.some((leaf) => !leaf.finishedAt && ['in_progress', 'active'].includes(leaf.status));
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!hasLive) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasLive]);

  const rolled = useMemo(() => tasks.map((node) => rollup(node, now)), [tasks, now]);
  const starts = rolled.map((r) => r.start).filter((n) => n != null);
  const ends = rolled.map((r) => r.end).filter((n) => n != null);
  const start = starts.length ? Math.min(...starts) : null;
  const end = ends.length ? Math.max(...ends) : null;
  const bounds = { start: start ?? now, span: start != null && end != null ? Math.max(1, end - start) : 1, now };
  const totalSeconds = rolled.reduce((total, r) => total + (r.seconds ?? 0), 0);
  const done = leaves.filter((leaf) => leaf.status === 'done').length;
  const groups = collectGroups(tasks);
  const sortedLeaves = useMemo(() => leaves.slice().sort((a, b) => (toTime(a.startedAt) ?? 0) - (toTime(b.startedAt) ?? 0)), [leaves]);
  const dayGroups = useMemo(() => {
    const map = new Map();
    for (const leaf of sortedLeaves) {
      const startTime = toTime(leaf.startedAt);
      if (startTime == null) continue;
      const key = formatDay(startTime);
      const seconds = leaf.finishedAt ? Math.max(0, (toTime(leaf.finishedAt) - startTime) / 1000) : 0;
      map.set(key, (map.get(key) ?? 0) + seconds);
    }
    return [...map.entries()];
  }, [sortedLeaves]);
  const toggle = (id) => setCollapsed((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  return (
    <section className="shall-timeline" aria-labelledby="shall-timeline-title">
      <style>{TIMELINE_CSS}</style>
      <header className="shall-timeline__head">
        <div>
          <p className="shall-timeline__eyebrow">Timeline</p>
          <h2 className="shall-timeline__title" id="shall-timeline-title">{title}</h2>
          <p className="shall-timeline__sub">
            Task trees and recorded times from the delivery session. Durations and totals are calculated from start/finish timestamps.
          </p>
        </div>
        <div className="shall-timeline__tabs" role="tablist" aria-label="Timeline view">
          <button type="button" role="tab" aria-selected={view === 'tree'} onClick={() => setView('tree')}>Task tree</button>
          <button type="button" role="tab" aria-selected={view === 'report'} onClick={() => setView('report')}>Time report</button>
        </div>
      </header>
      <div className="shall-timeline__body">
        <div className="shall-timeline__summary">
          <div className="shall-timeline__stat"><span className="shall-timeline__stat-label">Tracked time</span><span className="shall-timeline__stat-value">{formatDuration(totalSeconds)}</span></div>
          <div className="shall-timeline__stat"><span className="shall-timeline__stat-label">Tasks complete</span><span className="shall-timeline__stat-value">{done} / {leaves.length}</span></div>
          <div className="shall-timeline__stat"><span className="shall-timeline__stat-label">Completion</span><span className="shall-timeline__stat-value">{leaves.length ? Math.round((done / leaves.length) * 100) : 0}%</span></div>
          <div className="shall-timeline__stat"><span className="shall-timeline__stat-label">Report window</span><span className="shall-timeline__stat-value" style={{ fontSize: '13px', lineHeight: 1.5 }}>{formatDay(start)}<br />{formatClock(start)} – {formatClock(end)}</span></div>
        </div>

        {view === 'tree' ? (
          <>
            <div className="shall-timeline__toolbar">
              <button type="button" onClick={() => setCollapsed(new Set())}>Expand all</button>
              <button type="button" onClick={() => setCollapsed(new Set(groups))}>Collapse all</button>
            </div>
            {tasks.length ? (
              <ul className="shall-timeline__tree" role="tree" aria-label="Task tree">
                {tasks.map((node) => (
                  <TreeNode
                    key={node.id}
                    node={node}
                    depth={0}
                    rolled={rollup(node, now)}
                    bounds={bounds}
                    collapsed={collapsed}
                    onToggle={toggle}
                  />
                ))}
              </ul>
            ) : (
              <div className="shall-timeline__empty">No tasks recorded for this report.</div>
            )}
          </>
        ) : (
          <>
            {sortedLeaves.length ? (
              <table className="shall-timeline__report-table">
                <thead>
                  <tr><th>Task</th><th>Date</th><th>Started</th><th>Finished</th><th className="num">Duration</th><th className="num">Share</th></tr>
                </thead>
                <tbody>
                  {sortedLeaves.map((leaf) => {
                    const leafStart = toTime(leaf.startedAt);
                    const leafEnd = leaf.finishedAt ? toTime(leaf.finishedAt) : (['in_progress', 'active'].includes(leaf.status) ? now : null);
                    const seconds = leafStart != null && leafEnd != null ? Math.max(0, (leafEnd - leafStart) / 1000) : null;
                    const share = totalSeconds > 0 && seconds != null ? Math.round((seconds / totalSeconds) * 100) : 0;
                    const meta = STATUS_META[leaf.status] ?? STATUS_META.pending;
                    return (
                      <tr key={leaf.id}>
                        <td><span className="shall-timeline__node-title" style={{ whiteSpace: 'normal' }}>{leaf.title}</span><span className="shall-timeline__node-note" style={{ whiteSpace: 'normal' }}>{meta.label}</span></td>
                        <td>{formatDay(leafStart)}</td>
                        <td>{formatClock(leafStart)}</td>
                        <td>{formatClock(leafEnd)}</td>
                        <td className="num">{formatDuration(seconds)}</td>
                        <td className="num">{share}%</td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr><td colSpan={4}>Total recorded time</td><td className="num">{formatDuration(totalSeconds)}</td><td className="num">100%</td></tr>
                </tfoot>
              </table>
            ) : (
              <div className="shall-timeline__empty">No timed tasks to report.</div>
            )}
            {dayGroups.length > 0 && (
              <p className="shall-timeline__report-note">
                Daily report: {dayGroups.map(([day, seconds]) => `${day} — ${formatDuration(seconds)}`).join(' · ')}.
                {' '}Times are sample delivery records; totals include only recorded leaf tasks.
              </p>
            )}
          </>
        )}
      </div>
    </section>
  );
}
