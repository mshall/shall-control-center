#!/usr/bin/env node
/**
 * Real-keyboard end-to-end QA for the full three-level Lantern Meadows Godot reference project.
 *
 * What this does (nothing in the product source is read-modify-written):
 *   1. starts the local runtime against a fresh isolated temp data dir on a dynamic port;
 *   2. creates the Godot reference project through the public API and runs the real
 *      Godot 4.8 web export through the product's own `godot-export` endpoint;
 *   3. opens the exported page in headless Chrome via Playwright, focuses the canvas and
 *      completes ALL THREE levels using only real Playwright keyboard.down/up events;
 *   4. verifies saved all-complete after reload, N replay, R restart, V variant, L language,
 *      M mute (and whether mute actually suppresses new sound cues);
 *   5. writes evidence JSON + screenshots and exits 0 only when every required check passed.
 *
 * The controller is a QA-side player, not a game change: it reads the game's own
 * `window.__shallGodotReferenceTrace`, plans a route over the level geometry (exactly
 * the same circle-vs-rect collision rule as the game), waits at the level start to
 * bait the chasing shadow, then steers with collision-checked 8-direction key holds.
 * It never mutates game state or calls any Godot method.
 *
 * Reproduce (from the repository root):
 *   npm install --prefix scripts/qa/godot-reference     # playwright-core only (dev tooling)
 *   node scripts/qa/godot-reference/run.mjs
 *
 * Environment overrides:
 *   PLAYWRIGHT_CORE  path to a playwright-core package dir (default: local node_modules,
 *                    then /tmp/shall-visual/node_modules/playwright-core)
 *   CHROME_PATH      Chrome executable (default: macOS Google Chrome)
 *   KEEP_QA_DATA=1   keep the temp data dir (default: removed after the run)
 *   QA_PLAN_ONLY=1   only print the computed route/wait plan and exit
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..', '..');
const EVIDENCE_PATH = join(ROOT, 'reports', 'evidence', 'godot-reference-keyboard-qa.json');
const SHOT_DIR = join(ROOT, 'reports', 'screenshots');
const SHOT_PREFIX = 'godot-reference-keyboard-';
const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
const nowIso = () => new Date().toISOString();
const envFlag = (value) => value === '1' || value === 'true';

// ---------------------------------------------------------------------------
// Geometry, route planning and the shadow simulator (QA-side only)
// ---------------------------------------------------------------------------
const R = 11;
const SPEED = 150;
const STEP = 2;
const X0 = 20;
const Y0 = 56;
const NX = 301;
const NY = 144;
const DIR8 = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2],
];

function circleHitsRect(cx, cy, r, rx, ry, rw, rh) {
  const nx = Math.max(rx, Math.min(cx, rx + rw));
  const ny = Math.max(ry, Math.min(cy, ry + rh));
  return (cx - nx) ** 2 + (cy - ny) ** 2 < r * r;
}

/** Mirrors the game's _blocked() for a player centre (level walls are [x, y, w, h]). */
function blocked(lev, x, y) {
  if (x < 20 || x > 620 || y < 56 || y > 342) return true;
  for (const w of lev.walls) if (circleHitsRect(x, y, R, w[0], w[1], w[2], w[3])) return true;
  return false;
}

const nodeX = (n) => X0 + (n % NX) * STEP;
const nodeY = (n) => Y0 + Math.floor(n / NX) * STEP;

function buildModel(index, lev) {
  const free = new Uint8Array(NX * NY);
  for (let y = 0; y < NY; y++) {
    for (let x = 0; x < NX; x++) {
      if (!blocked(lev, X0 + x * STEP, Y0 + y * STEP)) free[y * NX + x] = 1;
    }
  }
  const ffCands = lev.fireflies.map(([fx, fy]) => {
    const ids = [];
    for (let y = 0; y < NY; y++) {
      for (let x = 0; x < NX; x++) {
        const n = y * NX + x;
        // Tight approach nodes (well inside the game's 24 px collection radius): the firefly
        // is collected before the planned polyline ends, so the follower never has to
        // 'overshoot' its own path to trigger collection.
        if (free[n] && Math.hypot(X0 + x * STEP - fx, Y0 + y * STEP - fy) < 12) ids.push(n);
      }
    }
    return ids;
  });
  const exitCands = [];
  {
    const e = lev.exit;
    for (let y = 0; y < NY; y++) {
      for (let x = 0; x < NX; x++) {
        const n = y * NX + x;
        if (free[n] && circleHitsRect(X0 + x * STEP, Y0 + y * STEP, R, e.x, e.y, e.w, e.h)) exitCands.push(n);
      }
    }
  }
  return { index, level: lev, free, ffCands, exitCands, shadow: lev.shadow ?? null };
}

function nearestFreeNode(model, x, y) {
  const cx = Math.max(0, Math.min(NX - 1, Math.round((x - X0) / STEP)));
  const cy = Math.max(0, Math.min(NY - 1, Math.round((y - Y0) / STEP)));
  let best = -1;
  let bestDist = Infinity;
  for (let rad = 0; rad <= 18; rad++) {
    for (let dy = -rad; dy <= rad; dy++) {
      for (let dx = -rad; dx <= rad; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== rad) continue;
        const gx = cx + dx;
        const gy = cy + dy;
        if (gx < 0 || gx >= NX || gy < 0 || gy >= NY) continue;
        const n = gy * NX + gx;
        if (!model.free[n]) continue;
        const d = Math.hypot(X0 + gx * STEP - x, Y0 + gy * STEP - y);
        if (d < bestDist) {
          bestDist = d;
          best = n;
        }
      }
    }
    if (best >= 0 && bestDist <= rad * STEP + STEP) break;
  }
  return best;
}

function dijkstra(model, sourceNode) {
  const { free } = model;
  const total = NX * NY;
  const dist = new Float64Array(total).fill(Infinity);
  const prev = new Int32Array(total).fill(-1);
  const heapD = [];
  const heapI = [];
  const push = (d, i) => {
    let c = heapD.length;
    heapD.push(d);
    heapI.push(i);
    while (c > 0) {
      const p = (c - 1) >> 1;
      if (heapD[p] <= heapD[c]) break;
      [heapD[p], heapD[c]] = [heapD[c], heapD[p]];
      [heapI[p], heapI[c]] = [heapI[c], heapI[p]];
      c = p;
    }
  };
  const pop = () => {
    const d = heapD[0];
    const i = heapI[0];
    const ld = heapD.pop();
    const li = heapI.pop();
    if (heapD.length) {
      heapD[0] = ld;
      heapI[0] = li;
      let p = 0;
      for (;;) {
        const l = 2 * p + 1;
        const r = l + 1;
        let m = p;
        if (l < heapD.length && heapD[l] < heapD[m]) m = l;
        if (r < heapD.length && heapD[r] < heapD[m]) m = r;
        if (m === p) break;
        [heapD[m], heapD[p]] = [heapD[p], heapD[m]];
        [heapI[m], heapI[p]] = [heapI[p], heapI[m]];
        p = m;
      }
    }
    return [d, i];
  };
  dist[sourceNode] = 0;
  push(0, sourceNode);
  while (heapD.length) {
    const [d, i] = pop();
    if (d > dist[i]) continue;
    const x = i % NX;
    const y = (i - x) / NX;
    for (const [dx, dy, dd] of DIR8) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || nx >= NX || ny < 0 || ny >= NY) continue;
      const ni = ny * NX + nx;
      if (!free[ni]) continue;
      // No diagonal corner cutting: both orthogonal neighbours must be free.
      if (dx && dy && (!free[y * NX + nx] || !free[ny * NX + x])) continue;
      const nd = d + dd * STEP;
      if (nd >= dist[ni]) continue;
      dist[ni] = nd;
      prev[ni] = i;
      push(nd, ni);
    }
  }
  return { dist, prev };
}

function bestLeg(model, fromNode, target, cache) {
  const spec = target.kind === 'ff' ? `ff${target.index}` : 'exit';
  const key = `${fromNode}|${spec}`;
  if (cache && cache.has(key)) return cache.get(key);
  const search = dijkstra(model, fromNode);
  const cands = target.kind === 'ff' ? model.ffCands[target.index] : model.exitCands;
  let bn = -1;
  let bd = Infinity;
  for (const c of cands) {
    const d = search.dist[c];
    if (d < bd) {
      bd = d;
      bn = c;
    }
  }
  if (bn < 0 || !Number.isFinite(bd)) return null;
  const nodes = [];
  let cur = bn;
  while (cur !== -1 && cur !== fromNode) {
    nodes.push(cur);
    cur = search.prev[cur];
  }
  if (cur !== fromNode) return null;
  nodes.push(fromNode);
  nodes.reverse();
  const pts = nodes.map((n) => [nodeX(n), nodeY(n)]);
  const leg = { target, nodes, pts, endNode: bn, lengthPx: bd };
  if (cache) cache.set(key, leg);
  return leg;
}

function routeForOrder(model, order) {
  let fromNode = nearestFreeNode(model, model.level.start.x, model.level.start.y);
  const legs = [];
  const combined = [];
  let total = 0;
  const targets = [...order.map((i) => ({ kind: 'ff', index: i })), { kind: 'exit' }];
  for (const t of targets) {
    const leg = bestLeg(model, fromNode, t, new Map());
    if (!leg) return null;
    for (let i = legs.length === 0 ? 0 : 1; i < leg.nodes.length; i++) combined.push(leg.nodes[i]);
    legs.push(leg);
    total += leg.lengthPx;
    fromNode = leg.endNode;
  }
  return { legs, total, combined };
}

/** TSP DP over firefly targets, pairwise distances from fine-grid Dijkstra searches. */
function planOrder(model) {
  const lev = model.level;
  const N = lev.fireflies.length;
  if (N === 0) return [];
  const startNode = nearestFreeNode(model, lev.start.x, lev.start.y);
  const ffNodes = lev.fireflies.map(([x, y]) => nearestFreeNode(model, x, y));
  const searches = [startNode, ...ffNodes].map((n) => dijkstra(model, n));
  const minTo = (search, cands) => {
    let best = Infinity;
    for (const c of cands) if (search.dist[c] < best) best = search.dist[c];
    return best;
  };
  const dStart = (i) => minTo(searches[0], model.ffCands[i]);
  const dFF = (i, j) => minTo(searches[1 + i], model.ffCands[j]);
  const dExit = (i) => minTo(searches[1 + i], model.exitCands);
  const full = (1 << N) - 1;
  const dp = Array.from({ length: 1 << N }, () => new Float64Array(N).fill(Infinity));
  const parent = Array.from({ length: 1 << N }, () => new Int16Array(N).fill(-1));
  for (let i = 0; i < N; i++) dp[1 << i][i] = dStart(i);
  for (let mask = 1; mask <= full; mask++) {
    for (let i = 0; i < N; i++) {
      if (!(mask & (1 << i)) || !Number.isFinite(dp[mask][i])) continue;
      for (let j = 0; j < N; j++) {
        if (mask & (1 << j)) continue;
        const nm = mask | (1 << j);
        const nd = dp[mask][i] + dFF(i, j);
        if (nd < dp[nm][j]) {
          dp[nm][j] = nd;
          parent[nm][j] = i;
        }
      }
    }
  }
  let best = Infinity;
  let last = -1;
  for (let i = 0; i < N; i++) {
    const t = dp[full][i] + dExit(i);
    if (t < best) {
      best = t;
      last = i;
    }
  }
  if (last < 0) return null;
  const order = [];
  let mask = full;
  let cur = last;
  while (cur >= 0) {
    order.push(cur);
    const p = parent[mask][cur];
    mask ^= 1 << cur;
    cur = p;
  }
  order.reverse();
  return order;
}

/** Idealised run of the planned polyline (player 150 px/s, shadow homing at its level speed). */
function simulateRoute(model, route, waitSec) {
  const lev = model.level;
  const pts = route.combined.map((n) => [nodeX(n), nodeY(n)]);
  let px = lev.start.x;
  let py = lev.start.y;
  let sx = null;
  let sy = null;
  let speed = 0;
  if (model.shadow) {
    sx = model.shadow.x;
    sy = model.shadow.y;
    speed = model.shadow.speed;
  }
  const dt = 1 / 60;
  let t = 0;
  let minD = Infinity;
  let caught = false;
  for (let st = 0; st < Math.round(waitSec / dt); st++) {
    if (sx !== null) {
      const dvx = px - sx;
      const dvy = py - sy;
      const d = Math.hypot(dvx, dvy);
      if (d < minD) minD = d;
      if (d < 21) {
        caught = true;
        break;
      }
      sx += (dvx / d) * speed * dt;
      sy += (dvy / d) * speed * dt;
    }
    t += dt;
  }
  let idxP = 1;
  while (!caught && idxP < pts.length) {
    let remain = SPEED * dt;
    while (remain > 0 && idxP < pts.length) {
      const [tx, ty] = pts[idxP];
      const dx = tx - px;
      const dy = ty - py;
      const d = Math.hypot(dx, dy);
      if (d <= remain) {
        px = tx;
        py = ty;
        remain -= d;
        idxP++;
      } else {
        px += (dx / d) * remain;
        py += (dy / d) * remain;
        remain = 0;
      }
    }
    if (sx !== null) {
      const dvx = px - sx;
      const dvy = py - sy;
      const d = Math.hypot(dvx, dvy);
      if (d < minD) minD = d;
      if (d < 21) {
        caught = true;
        break;
      }
      sx += (dvx / d) * speed * dt;
      sy += (dvy / d) * speed * dt;
    }
    t += dt;
  }
  return {
    done: !caught,
    caught,
    minShadowDistance: sx === null ? null : Math.round(minD * 10) / 10,
    timeS: Math.round(t * 100) / 100,
    lengthPx: Math.round(route.total * 10) / 10,
  };
}

/**
 * The shadow homes in on the player at 36/42 px/s. Standing at the start lets it come close;
 * slipping past it then buys a wide margin for the whole route. We simulate every 250 ms
 * wait with a real-time polyline run and keep the waits that clear the route, best margin
 * first. A 45 px buffer after the wait keeps the bait itself safe (stumble radius is 21).
 */
function planWaitCandidates(model, route) {
  if (!model.shadow) return [{ waitSec: 0, waitMs: 0, minShadowDistance: null, timeS: null }];
  const lev = model.level;
  const startDist = Math.hypot(lev.start.x - model.shadow.x, lev.start.y - model.shadow.y);
  const candidates = [];
  for (let q = 0; q <= 32; q++) {
    const waitSec = q * 0.25;
    const remainingAtWaitEnd = startDist - model.shadow.speed * waitSec;
    if (remainingAtWaitEnd < 45) continue;
    const sim = simulateRoute(model, route, waitSec);
    if (!sim.done) continue;
    candidates.push({
      waitSec,
      waitMs: Math.round(waitSec * 1000),
      marginAfterWait: Math.round((remainingAtWaitEnd - 21) * 10) / 10,
      minShadowDistance: sim.minShadowDistance,
      timeS: sim.timeS,
      lengthPx: sim.lengthPx,
    });
  }
  candidates.sort((a, b) => b.minShadowDistance - a.minShadowDistance || a.waitSec - b.waitSec);
  if (!candidates.length) candidates.push({ waitSec: 0, waitMs: 0, minShadowDistance: null });
  return candidates;
}

function planModel(model) {
  const order = planOrder(model);
  if (!order) throw new Error(`no route found for level ${model.level.id}`);
  const route = routeForOrder(model, order);
  if (!route) throw new Error(`no exact route for level ${model.level.id}`);
  const waitCandidates = planWaitCandidates(model, route);
  model.plan = { order, route, waitCandidates };
  return model;
}

// ---------------------------------------------------------------------------
// Tool/browser resolution
// ---------------------------------------------------------------------------
function resolvePlaywrightCore() {
  const candidates = [
    process.env.PLAYWRIGHT_CORE,
    join(HERE, 'node_modules', 'playwright-core'),
    '/tmp/shall-visual/node_modules/playwright-core',
    '/tmp/shall-v3-visual/node_modules/playwright-core',
  ].filter(Boolean);
  for (const c of candidates) if (existsSync(c)) return c;
  throw new Error('playwright-core not found. Run: npm install --prefix scripts/qa/godot-reference');
}

function resolveChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean);
  for (const c of candidates) if (existsSync(c)) return c;
  throw new Error('Chrome not found. Set CHROME_PATH.');
}

function gitInfo() {
  try {
    const run = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
    return { branch: run(['branch', '--show-current']), head: run(['rev-parse', 'HEAD']), dirty: run(['status', '--porcelain']).length > 0 };
  } catch {
    return { branch: null, head: null, dirty: null };
  }
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createNetServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolvePort(port));
    });
  });
}

async function waitFor(predicate, timeoutMs, intervalMs = 10) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    last = await predicate();
    if (last) return last;
    await sleep(intervalMs);
  }
  return last ?? null;
}

// ---------------------------------------------------------------------------
// Plan-only debug entry (no browser): QA_PLAN_ONLY=1 node scripts/qa/godot-reference/run.mjs
// ---------------------------------------------------------------------------
if (envFlag(process.env.QA_PLAN_ONLY)) {
  const moduleUrl = pathToFileURL(join(ROOT, 'packages', 'shall-product', 'src', 'godotReference.js')).href;
  const { buildGodotReferenceFiles } = await import(moduleUrl);
  const levels = JSON.parse(buildGodotReferenceFiles({})['levels.json']).levels;
  for (let i = 0; i < levels.length; i++) {
    const model = planModel(buildModel(i, levels[i]));
    console.log(JSON.stringify({
      level: levels[i].id,
      order: model.plan.order,
      lengthPx: Math.round(model.plan.route.total * 10) / 10,
      waitCandidates: model.plan.waitCandidates.slice(0, 4),
    }));
  }
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
const evidence = {
  schema: 'shall-godot-reference-keyboard-qa/v1',
  generatedAt: nowIso(),
  git: gitInfo(),
  environment: { node: process.version, platform: `${process.platform}-${process.arch}`, chromePath: null, playwrightCore: null },
  pass: false,
  checks: {},
  summary: {},
};
mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
mkdirSync(SHOT_DIR, { recursive: true });

let server = null;
let serverLogs = { stdout: '', stderr: '' };
let dataDir = null;
let browser = null;
let context = null;
let page = null;
let keys = null;
let keyStats = null;
const screenshots = [];
let runtimeBase = null;
let runGameId = null;
const consoleMessages = [];
const consoleErrors = [];
const pageErrors = [];
const failedRequests = [];

function cleanupPageOutcome() {
  try {
    if (keys) keys.down.clear();
  } catch { /* ignore */ }
}

async function shot(name) {
  const file = join(SHOT_DIR, `${SHOT_PREFIX}${name}.png`);
  await page.screenshot({ path: file });
  screenshots.push(relative(ROOT, file));
  return relative(ROOT, file);
}

function makeKeys(pageHandle) {
  const down = new Set();
  const stats = new Map();
  const stat = (key) => {
    if (!stats.has(key)) stats.set(key, { down: 0, up: 0 });
    return stats.get(key);
  };
  const events = { total: 0 };
  async function set(desired) {
    const want = [...new Set(desired)];
    for (const k of [...down]) {
      if (want.includes(k)) continue;
      await pageHandle.keyboard.up(k);
      down.delete(k);
      stat(k).up += 1;
      events.total += 1;
    }
    for (const k of want) {
      if (down.has(k)) continue;
      await pageHandle.keyboard.down(k);
      down.add(k);
      stat(k).down += 1;
      events.total += 1;
    }
  }
  async function releaseAll() {
    await set([]);
  }
  return { set, releaseAll, down, stats, events };
}

function statsSnapshot() {
  const out = {};
  for (const [k, v] of keyStats.stats) out[k] = { ...v };
  return out;
}

async function tapKey(key, holdMs = 80) {
  await keys.releaseAll();
  await page.keyboard.down(key);
  await sleep(holdMs);
  await page.keyboard.up(key);
  await sleep(90);
  return page.evaluate(() => window.__shallGodotReferenceSignal || null);
}

async function holdKeys(list, ms) {
  await keys.set(list);
  await sleep(ms);
  await keys.releaseAll();
  await sleep(140);
}

const trace = () => page.evaluate(() => window.__shallGodotReferenceTrace || null);
const signalNow = () => page.evaluate(() => window.__shallGodotReferenceSignal || null);

async function clickCanvasSafely() {
  const box = await page.locator('canvas').boundingBox();
  if (!box) throw new Error('canvas not found');
  // Centre-ish of the canvas maps inside the playfield, never on the bottom d-pad.
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.35);
  await sleep(120);
  return box;
}

/** Map a held direction (-1|0|1 per axis) to the real arrow keys. */
function dirToKeys(dx, dy) {
  const out = [];
  if (dx > 0) out.push('ArrowRight');
  else if (dx < 0) out.push('ArrowLeft');
  if (dy > 0) out.push('ArrowDown');
  else if (dy < 0) out.push('ArrowUp');
  return out;
}

/**
 * One control tick: simulate holding each of the 8 directions (+ idle) for 4 game frames
 * with the game's exact axis-separated collision, then pick the direction whose end point
 * makes the most progress along the planned polyline (small off-path penalty, carrot tie-break).
 */
function chooseDirection(model, x, y, px, py, prog, target) {
  const lev = model.level;
  const m = px.length;
  const carrot = Math.min(m - 1, prog + 8);
  const frameStep = SPEED / 60;
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1], [0, 0]];
  let best = null;
  for (const d of dirs) {
    const len = Math.hypot(d[0], d[1]);
    let nx = x;
    let ny = y;
    if (len > 0) {
      for (let f = 0; f < 4; f++) {
        const sx = (d[0] / len) * frameStep;
        const sy = (d[1] / len) * frameStep;
        if (!blocked(lev, nx + sx, ny)) nx += sx;
        if (!blocked(lev, nx, ny + sy)) ny += sy;
      }
    }
    const hi = Math.min(m - 1, prog + 50);
    let bi = prog;
    let bd = Infinity;
    for (let i = prog; i <= hi; i++) {
      const dd = (px[i] - nx) ** 2 + (py[i] - ny) ** 2;
      if (dd < bd) {
        bd = dd;
        bi = i;
      }
    }
    bd = Math.sqrt(bd);
    const dcar = Math.hypot(px[carrot] - nx, py[carrot] - ny);
    // The polyline may end just inside the game's goal region (fireflies: <24 px of the
    // centre; exit: the 11 px player circle overlaps the exit rect). A move that puts the
    // simulated position inside that region must always beat standing at the path end.
    let goalBonus = 0;
    if (target.kind === 'ff') {
      const [fx, fy] = lev.fireflies[target.index];
      if (Math.hypot(nx - fx, ny - fy) < 24) goalBonus = 10000;
    } else if (circleHitsRect(nx, ny, R, lev.exit.x, lev.exit.y, lev.exit.w, lev.exit.h)) {
      goalBonus = 10000;
    }
    const score = goalBonus + bi * STEP - 0.35 * bd + (len > 0 ? 0.01 : 0) - 0.001 * dcar;
    if (!best || score > best.score) best = { d, score };
  }
  return best.d;
}

/**
 * Follow one planned leg. Returns early when the firefly is collected, the level status
 * changed, a stumble happened, the path ended or progress stalled (caller re-plans).
 */
async function followLeg(model, leg, ctx) {
  const px = leg.pts.map((p) => p[0]);
  const py = leg.pts.map((p) => p[1]);
  const m = px.length;
  let prog = 0;
  let maxProg = 0;
  let lastAdvanceWall = Date.now();
  let stallWindows = 0;
  while (true) {
    if (Date.now() - ctx.levelStartedWall > 180000) {
      await keys.releaseAll();
      return { end: 'levelTimeout', trace: ctx.lastTrace };
    }
    let tMark = performance.now();
    const tr = await trace();
    ctx.timings.traceMs += performance.now() - tMark;
    ctx.tracePolls += 1;
    ctx.lastTrace = tr;
    if (!tr) throw new Error('trace was cleared');
    if (tr.level !== model.index) {
      await keys.releaseAll();
      return { end: 'levelChange', trace: tr };
    }
    if (tr.status !== 'playing') {
      await keys.releaseAll();
      return { end: 'status', trace: tr };
    }
    if (tr.stumbles > ctx.stumbleBaseline) {
      await keys.releaseAll();
      return { end: 'stumble', trace: tr };
    }
    if (leg.target.kind === 'ff' && !tr.remaining.includes(leg.target.index)) {
      await keys.releaseAll();
      return { end: 'collected', trace: tr };
    }
    const lo = Math.max(0, prog - 10);
    const hi = Math.min(m - 1, prog + 70);
    let bi = prog;
    let bd = Infinity;
    for (let i = lo; i <= hi; i++) {
      const dd = (px[i] - tr.x) ** 2 + (py[i] - tr.y) ** 2;
      if (dd < bd) {
        bd = dd;
        bi = i;
      }
    }
    prog = bi;
    if (prog > maxProg) {
      maxProg = prog;
      lastAdvanceWall = Date.now();
      stallWindows = 0;
    }
    // Do NOT stop just because the nearest polyline node is the last one: the nearest grid
    // node can already be an exit/collection candidate while the continuous player centre
    // is still a fraction of a pixel outside the goal region. chooseDirection() gives any
    // candidate move into the goal region a large bonus, so keep steering until the game
    // itself reports the collection/status change. Stall detection re-plans if needed.
    if (Date.now() - lastAdvanceWall > 2200) {
      stallWindows += 1;
      await keys.releaseAll();
      return { end: 'stuck', trace: tr };
    }
    tMark = performance.now();
    const dir = chooseDirection(model, tr.x, tr.y, px, py, prog, leg.target);
    ctx.timings.chooseMs += performance.now() - tMark;
    tMark = performance.now();
    await keys.set(dirToKeys(dir[0], dir[1]));
    ctx.timings.keyMs += performance.now() - tMark;
    ctx.timings.ticks += 1;
    await sleep(1);
  }
}

function targetsFromRemaining(model, remaining) {
  const rem = new Set(remaining);
  const ordered = model.plan.order.filter((i) => rem.has(i));
  for (const i of remaining) if (!ordered.includes(i)) ordered.push(i);
  const targets = ordered.map((i) => ({ kind: 'ff', index: i }));
  if (remaining.length === 0) targets.push({ kind: 'exit' });
  return targets;
}

function planLegsFromTrace(model, tr, targets, cache) {
  let fromNode = nearestFreeNode(model, tr.x, tr.y);
  if (fromNode < 0) return null;
  const legs = [];
  for (const t of targets) {
    const leg = bestLeg(model, fromNode, t, cache);
    if (!leg) return null;
    legs.push(leg);
    fromNode = leg.endNode;
  }
  return legs;
}

/**
 * Run one level: bait-wait (shadow levels), then plan + follow remaining fireflies (in the
 * planned order) and finally the exit. `attempt` selects the next best wait candidate
 * after an automatic stumble reset (collected fireflies survive a stumble).
 */
async function runLevel(model, entryWall, attempt = 0) {
  const levelStartedWall = entryWall;
  const startedWall = Date.now();
  let waitDone = false;
  let waitStartWall = entryWall;
  const waitList = model.plan.waitCandidates;
  let waitChoice = waitList[Math.min(attempt, waitList.length - 1)];
  let waitMs = waitChoice.waitMs;
  let legs = null;
  let cache = new Map();
  const ctx = {
    levelStartedWall: startedWall,
    tracePolls: 0,
    stumbleBaseline: 0,
    lastTrace: null,
    timings: { traceMs: 0, chooseMs: 0, keyMs: 0, sleepMs: 0, planMs: 0, followMs: 0, ticks: 0 },
  };
  const keyEventsAtEntry = keys.events.total;
  const stumbles = [];
  let exitTrace = null;
  let outcome = null;
  const entryTrace = await trace();
  ctx.stumbleBaseline = entryTrace.stumbles;
  let lastCollected = entryTrace.collected;
  let pollCount0 = ctx.tracePolls;
  let firstPlayWall = null;

  while (true) {
    const tr = await trace();
    ctx.lastTrace = tr;
    ctx.tracePolls += 1;
    if (!tr) throw new Error('trace unavailable during level');
    if (tr.level !== model.index) throw new Error(`unexpected level while running ${model.level.id}: ${tr.level}`);
    if (tr.stumbles > ctx.stumbleBaseline) {
      stumbles.push({ at: tr.stumbles, wallMs: Date.now() - startedWall, x: tr.x, y: tr.y });
      ctx.stumbleBaseline = tr.stumbles;
      await keys.releaseAll();
      legs = null;
      cache = new Map();
      // Re-bait with the next-best safe wait candidate after a reset.
      attempt += 1;
      waitChoice = waitList[Math.min(attempt, waitList.length - 1)];
      waitMs = waitChoice.waitMs;
      waitStartWall = Date.now();
      waitDone = waitMs <= 0;
      firstPlayWall = null;
      continue;
    }
    if (tr.status === 'complete' || tr.status === 'all_complete') {
      await keys.releaseAll();
      exitTrace = tr;
      outcome = tr.status === 'all_complete' ? 'all_complete' : 'complete';
      break;
    }
    if (tr.status !== 'playing') throw new Error(`unexpected status ${tr.status} on level ${model.level.id}`);
    if (Date.now() - startedWall > Number(process.env.QA_LEVEL_TIMEOUT_MS || 150000)) {
      await keys.releaseAll();
      outcome = 'timeout';
      exitTrace = tr;
      break;
    }
    if (!waitDone) {
      if (Date.now() - waitStartWall < waitMs) {
        await sleep(4);
        continue;
      }
      waitDone = true;
    }
    if (firstPlayWall === null) firstPlayWall = Date.now();
    if (tr.collected !== lastCollected) lastCollected = tr.collected;
    if (!legs) {
      const targets = targetsFromRemaining(model, tr.remaining);
      const tPlan = performance.now();
      legs = planLegsFromTrace(model, tr, targets, cache);
      ctx.timings.planMs += performance.now() - tPlan;
      if (!legs) throw new Error(`no QA route for level ${model.level.id} remaining=[${tr.remaining}]`);
    }
    const leg = legs[0];
    const out = await followLeg(model, leg, ctx);
    // NOTE: do not advance ctx.stumbleBaseline here — the loop top must see an increase
    // returned as 'stumble' so it can perform the re-bait wait after the reset.
    if (out.end === 'collected' || out.end === 'legEnd') {
      // The remaining legs were planned sequentially from this leg's planned end node.
      // Our continuous position is within a few px of it, so the follower's projection
      // finds the next path; no need to re-run Dijkstra for every remaining target.
      legs.shift();
      if (!legs.length) legs = null;
      await keys.releaseAll();
      continue;
    }
    if (out.end === 'stuck' || out.end === 'levelTimeout') {
      legs = null;
      await keys.releaseAll();
      continue;
    }
    if (out.end === 'status' || out.end === 'stumble') {
      legs = null;
      await keys.releaseAll();
      continue;
    }
    if (out.end === 'levelChange') throw new Error('level changed while following a leg');
    throw new Error(`unexpected follower result ${out.end}`);
  }
  await keys.releaseAll();
  return {
    level: model.index,
    levelId: model.level.id,
    fireflies: model.level.fireflies.length,
    waitRequestedMs: waitMs,
    waitChoice,
    waitAttempt: attempt,
    planOrder: model.plan.order,
    planLengthPx: Math.round(model.plan.route.total * 10) / 10,
    idealSim: waitChoice.minShadowDistance === null ? null : { minShadowDistance: waitChoice.minShadowDistance, timeS: waitChoice.timeS },
    entryTrace,
    exitTrace,
    outcome,
    durationMs: exitTrace ? Date.now() - startedWall : Date.now() - startedWall,
    firstPlayDelayMs: firstPlayWall === null ? null : firstPlayWall - startedWall,
    tracePolls: ctx.tracePolls - pollCount0,
    keyEventsDuringLevel: keys.events.total - keyEventsAtEntry,
    timings: Object.fromEntries(Object.entries(ctx.timings).map(([k, v]) => [k, Math.round(v * 10) / 10])),
    stumbles,
    waitReport: waitList.slice(0, 4).map((w) => ({ waitMs: w.waitMs, minShadowDistance: w.minShadowDistance ?? null, timeS: w.timeS ?? null })),
  };
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------
try {
  const pwPath = resolvePlaywrightCore();
  const chromePath = resolveChrome();
  evidence.environment.playwrightCore = pwPath;
  evidence.environment.chromePath = chromePath;
  try {
    evidence.environment.godot = execFileSync(process.env.GODOT_BIN || 'godot', ['--version'], { encoding: 'utf8' }).trim();
  } catch { evidence.environment.godot = null; }

  dataDir = mkdtempSync(join(tmpdir(), 'shall-godot-keyboard-qa-'));
  evidence.isolation = { dataDir, dataDirRemoved: false, kind: 'fresh mkdtemp dir + dynamic-port local runtime' };

  const port = await freePort();
  server = spawn(process.execPath, ['apps/local-runtime/src/server.js', '--port', String(port)], {
    cwd: ROOT,
    env: { ...process.env, SHALL_DATA_DIR: dataDir, PORT: String(port), SHALL_COCKPIT_AUTOSTART: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => { serverLogs.stdout += String(d); });
  server.stderr.on('data', (d) => { serverLogs.stderr += String(d); });
  runtimeBase = `http://127.0.0.1:${port}`;
  evidence.isolation.port = port;
  const healthy = await waitFor(async () => {
    if (server.exitCode !== null) throw new Error(`runtime exited early: ${serverLogs.stderr.slice(-600)}`);
    try {
      const r = await fetch(`${runtimeBase}/api/v1/health`);
      return r.ok;
    } catch {
      return false;
    }
  }, 30000, 100);
  if (!healthy) throw new Error(`runtime did not become healthy: ${serverLogs.stdout.slice(-600)} ${serverLogs.stderr.slice(-600)}`);

  async function api(path, method = 'GET', body) {
    const res = await fetch(`${runtimeBase}${path}`, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(240000),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* keep text */ }
    if (!res.ok) throw new Error(`API ${method} ${path} → ${res.status}: ${String(text).slice(0, 500)}`);
    return json;
  }

  const project = (await api('/api/v1/projects', 'POST', {
    name: 'V6 Godot Reference Keyboard QA',
    kind: 'greenfield',
  })).project;
  const game = await api('/api/v1/game-studio/games', 'POST', {
    projectId: project.id,
    name: 'Lantern Meadows Godot Reference',
    concept: 'Three-level reference parity test driven by real Playwright keyboard events.',
    platforms: ['web'],
    engine: 'godot',
  });
  runGameId = game.id;
  evidence.game = { gameId: game.id, projectId: project.id, name: game.name, engine: game.engine };

  const discovered = await api('/api/v1/game-studio/engines/discover', 'POST', {});
  const engines = discovered.engines || [];
  const godotEngine = engines.find((e) => e.adapterKey === 'godot' && e.status === 'detected');
  if (!godotEngine) throw new Error('no detected Godot engine after discover');
  const configured = await api(`/api/v1/game-studio/engines/${encodeURIComponent(godotEngine.id)}/configure`, 'POST', { configured: true });
  evidence.setup = {
    engines: engines.map((e) => ({ adapterKey: e.adapterKey, status: e.status, version: e.version ?? null })),
    godotEngine: { id: godotEngine.id, adapterKey: godotEngine.adapterKey, version: godotEngine.version, status: godotEngine.status, configuredStatus: configured.status },
  };

  const reference = await api(`/api/v1/game-studio/games/${encodeURIComponent(game.id)}/godot-reference`, 'POST', {});
  const exported = await api(`/api/v1/game-studio/games/${encodeURIComponent(game.id)}/godot-export`, 'POST', {});
  const gameAfter = await api(`/api/v1/game-studio/games/${encodeURIComponent(game.id)}`);
  evidence.setup.reference = {
    created: reference.created === true,
    mode: reference.mode,
    engine: reference.engine,
    engineVersion: reference.engineVersion,
    engineProjectRef: reference.engineProjectRef,
    levels: reference.levels,
    files: reference.files,
  };
  evidence.setup.export = {
    exported: exported.exported === true,
    target: exported.target,
    mode: exported.mode,
    engineVersion: exported.engineVersion,
    engineExportRef: exported.engineExportRef,
    bytes: exported.bytes,
    files: exported.files,
  };
  evidence.setup.afterExport = { engineProjectRef: gameAfter.engineProjectRef, engineExportRef: gameAfter.engineExportRef };
  if (!exported.exported || exported.mode !== 'godot_reference' || !String(exported.engineVersion || '').startsWith('4.8')) {
    throw new Error(`export was not a real Godot 4.8 reference export: ${JSON.stringify(exported).slice(0, 400)}`);
  }

  const projectDir = join(dataDir, reference.engineProjectRef);
  const levels = JSON.parse(readFileSync(join(projectDir, 'levels.json'), 'utf8')).levels;
  evidence.levels = levels.map((l) => ({ id: l.id, fireflies: l.fireflies.length, shadow: l.shadow ?? null }));
  const models = levels.map((lev, i) => planModel(buildModel(i, lev)));
  evidence.plans = models.map((m) => ({
    levelId: m.level.id,
    order: m.plan.order,
    lengthPx: Math.round(m.plan.route.total * 10) / 10,
    waitCandidates: m.plan.waitCandidates.slice(0, 5),
    chosenWaitMs: m.plan.waitCandidates[0].waitMs,
    idealSim: m.plan.waitCandidates[0].minShadowDistance === null ? null : {
      minShadowDistance: m.plan.waitCandidates[0].minShadowDistance,
      timeS: m.plan.waitCandidates[0].timeS,
    },
  }));

  const { chromium } = createRequire(import.meta.url)(pwPath);
  browser = await chromium.launch({
    executablePath: chromePath,
    headless: true,
    args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
  });
  context = await browser.newContext({ viewport: { width: 1024, height: 768 } });
  page = await context.newPage();
  page.on('console', (msg) => {
    const entry = { type: msg.type(), text: msg.text() };
    consoleMessages.push(entry);
    if (msg.type() === 'error') consoleErrors.push(entry.text);
  });
  page.on('pageerror', (err) => pageErrors.push(String(err?.message || err)));
  page.on('requestfailed', (req) => failedRequests.push({ url: req.url(), error: req.failure()?.errorText ?? null }));

  const url = `${runtimeBase}/godot-web/${game.id}/index.html`;
  evidence.url = url;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => !!window.__shallGodotReferenceTrace, { timeout: 60000 });
  await sleep(1200);
  keys = makeKeys(page);
  keyStats = keys;
  const canvasBox = await clickCanvasSafely();
  evidence.canvas = { width: canvasBox.width, height: canvasBox.height };
  const initialTrace = await trace();
  evidence.initialTrace = initialTrace;
  if (!initialTrace || initialTrace.status !== 'playing' || initialTrace.level !== 0) {
    throw new Error(`unexpected initial trace: ${JSON.stringify(initialTrace)}`);
  }

  const levelRuns = [];
  let expectedLevel = 0;
  let levelEntryWall = Date.now();
  let current = initialTrace;
  let transitionLog = [];
  let attemptByLevel = {};
  while (true) {
    if (current.status === 'all_complete') break;
    if (current.status !== 'playing') throw new Error(`expected playing, got ${current.status}`);
    if (current.level !== expectedLevel) throw new Error(`expected level ${expectedLevel}, got ${current.level}`);
    const run = await runLevel(models[expectedLevel], levelEntryWall, attemptByLevel[expectedLevel] ?? 0);
    levelRuns.push(run);
    evidence.keyboard = evidence.keyboard || {};
    evidence.keyboard.levels = levelRuns;
    current = run.exitTrace;
    if (run.outcome === 'complete' && expectedLevel < models.length - 1) {
      transitionLog.push({ fromLevel: expectedLevel, fromLevelId: models[expectedLevel].level.id, status: 'complete', at: nowIso() });
      await keys.releaseAll();
      await tapKey('n', 80);
      const before = Date.now();
      let next = null;
      while (Date.now() - before < 4000) {
        const t = await trace();
        if (t && t.level === expectedLevel + 1 && t.status === 'playing') {
          next = t;
          break;
        }
        await sleep(8);
      }
      if (!next) throw new Error(`N did not advance to level ${expectedLevel + 1}`);
      expectedLevel += 1;
      levelEntryWall = Date.now();
      current = next;
      continue;
    }
    if (run.outcome === 'all_complete') {
      transitionLog.push({ fromLevel: expectedLevel, fromLevelId: models[expectedLevel].level.id, status: 'all_complete', at: nowIso() });
      break;
    }
    throw new Error(`level ${expectedLevel} ended with outcome ${run.outcome}: ${JSON.stringify(run.exitTrace)}`);
  }

  await keys.releaseAll();
  const allCompleteTrace = await trace();
  evidence.allCompleteTrace = allCompleteTrace;
  evidence.transitions = transitionLog;

  evidence.checks.allThreeLevelsCompletedByKeyboard =
    levelRuns.length === 3 &&
    levelRuns[0].outcome === 'complete' && levelRuns[0].levelId === 'meadow' &&
    levelRuns[1].outcome === 'complete' && levelRuns[1].levelId === 'brook' &&
    levelRuns[2].outcome === 'all_complete' && levelRuns[2].levelId === 'grove' &&
    allCompleteTrace.status === 'all_complete' && allCompleteTrace.completed === 3 && allCompleteTrace.done === true;
  evidence.checks.allComplete = allCompleteTrace.status === 'all_complete' && allCompleteTrace.completed === 3 &&
    allCompleteTrace.done === true && allCompleteTrace.level === 2 && allCompleteTrace.levelId === 'grove' &&
    allCompleteTrace.collected === allCompleteTrace.total;

  await shot('all-complete');
  await sleep(350);

  // ---- reload preserves all_complete --------------------------------------
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => !!window.__shallGodotReferenceTrace, { timeout: 60000 });
  await sleep(1200);
  const afterReload = await trace();
  evidence.afterReloadAllComplete = afterReload;
  evidence.checks.reloadPreservesAllComplete = !!afterReload && afterReload.status === 'all_complete' &&
    afterReload.completed === 3 && afterReload.done === true && afterReload.level === 2 &&
    afterReload.levelId === 'grove' && afterReload.collected === afterReload.total;
  await clickCanvasSafely();
  await shot('all-complete-reloaded');

  // ---- N replays after all_complete ---------------------------------------
  const beforeN = await trace();
  const nSignal = await tapKey('n', 80);
  const afterN = await waitFor(async () => {
    const t = await trace();
    return t && t.status === 'playing' && t.level === 0 ? t : null;
  }, 3000, 10) || await trace();
  await sleep(120);
  const afterNStable = await trace();
  evidence.replay = { before: beforeN, after: afterNStable, signal: nSignal };
  evidence.checks.nReplayReset = afterNStable.status === 'playing' && afterNStable.level === 0 && afterNStable.levelId === 'meadow' &&
    afterNStable.completed === 0 && afterNStable.collected === 0 && afterNStable.done === false &&
    Array.isArray(afterNStable.remaining) && afterNStable.remaining.length === 3 &&
    Math.abs(afterNStable.x - 76) < 0.5 && Math.abs(afterNStable.y - 190) < 0.5;

  // ---- movement with real ArrowRight, then WASD probe ---------------------
  const moveBefore = await trace();
  await holdKeys(['ArrowRight'], 350);
  const moveAfterArrow = await trace();
  evidence.movement = { before: moveBefore, afterArrowRight: moveAfterArrow, arrowMovedPx: Math.round((moveAfterArrow.x - moveBefore.x) * 100) / 100 };
  evidence.checks.arrowKeyMovedAfterReplay = moveAfterArrow.x > moveBefore.x + 15 && Math.abs(moveAfterArrow.y - moveBefore.y) < 0.5;
  await holdKeys(['d'], 300);
  const moveAfterD = await trace();
  evidence.movement.afterKeyD = moveAfterD;
  evidence.movement.keyDMovedPx = Math.round((moveAfterD.x - moveAfterArrow.x) * 100) / 100;
  evidence.checks.wasdDMoved = moveAfterD.x > moveAfterArrow.x + 10;
  await holdKeys(['w'], 250);
  const moveAfterW = await trace();
  evidence.movement.afterKeyW = moveAfterW;
  evidence.movement.keyWMovedPx = Math.round((moveAfterW.y - moveAfterD.y) * 100) / 100;
  evidence.checks.wasdWMoved = moveAfterW.y < moveAfterD.y - 10;

  // ---- R restarts the current level --------------------------------------
  const beforeR = await trace();
  const rSignal = await tapKey('r', 80);
  await sleep(120);
  const afterR = await trace();
  evidence.restart = { before: beforeR, after: afterR, signal: rSignal };
  evidence.checks.rRestart = afterR.status === 'playing' && afterR.level === 0 && afterR.completed === 0 &&
    afterR.collected === 0 && afterR.stumbles === 0 && afterR.remaining.length === 3 &&
    Math.abs(afterR.x - 76) < 0.5 && Math.abs(afterR.y - 190) < 0.5 && beforeR.x > 76 + 15;

  // ---- V toggles variant (fresh run), L language, M mute -----------------
  const vSignal = await tapKey('v', 80);
  await sleep(140);
  const afterV = await trace();
  evidence.variant = { before: afterR, after: afterV, signal: vSignal };
  evidence.checks.vToggleVariant = afterV.variant === 'twilight' && afterV.status === 'playing' &&
    afterV.level === 0 && afterV.collected === 0 && afterV.completed === 0 &&
    Math.abs(afterV.x - 76) < 0.5 && Math.abs(afterV.y - 190) < 0.5;
  await shot('twilight');

  const lSignal = await tapKey('l', 80);
  await sleep(140);
  const afterL = await trace();
  evidence.language = { before: afterV, after: afterL, signal: lSignal };
  evidence.checks.lToggleLanguage = afterL.language === 'ar' && afterL.status === 'playing' && afterL.level === 0;
  const mSignal = await tapKey('m', 80);
  await sleep(160);
  const afterM = await trace();
  evidence.mute = { before: afterL, after: afterM, signal: mSignal };
  evidence.checks.mToggleMute = afterM.muted === true && afterM.language === 'ar' && afterM.variant === 'twilight';
  await shot('twilight-arabic-muted');

  // ---- settings persist across reload ------------------------------------
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => !!window.__shallGodotReferenceTrace, { timeout: 60000 });
  await sleep(1200);
  const afterSettingsReload = await trace();
  evidence.afterSettingsReload = afterSettingsReload;
  evidence.checks.settingsPersistAcrossReload = afterSettingsReload.variant === 'twilight' &&
    afterSettingsReload.language === 'ar' && afterSettingsReload.muted === true &&
    afterSettingsReload.status === 'playing' && afterSettingsReload.level === 0 &&
    afterSettingsReload.completed === 0 && afterSettingsReload.collected === 0;
  await clickCanvasSafely();
  const settingsShot = await shot('reloaded-twilight-arabic-muted');

  // ---- mute actually suppresses new sound cues, unmute restores them ------
  const soundBeforeMutedMove = afterSettingsReload.soundEvents;
  await holdKeys(['ArrowRight', 'ArrowUp'], 820);
  await sleep(160);
  const afterMutedCollect = await trace();
  evidence.muteEffect = {
    before: afterSettingsReload,
    afterCollectWhileMuted: afterMutedCollect,
    soundEventsBefore: soundBeforeMutedMove,
    soundEventsAfter: afterMutedCollect.soundEvents,
    collectedWhileMuted: afterMutedCollect.collected,
    mutedCollectCollectedOne: afterMutedCollect.collected >= 1,
    mutedCollectSoundDelta: afterMutedCollect.soundEvents - soundBeforeMutedMove,
  };
  evidence.checks.muteSuppressesNewSound = afterMutedCollect.collected >= 1 && afterMutedCollect.soundEvents === soundBeforeMutedMove;
  await shot('twilight-arabic-muted-collected');

  const m2Signal = await tapKey('m', 80);           // unmute
  await sleep(120);
  const afterUnmute = await trace();
  const r2Signal = await tapKey('r', 80);           // restart level 0, keeps unmuted
  await sleep(160);
  const beforeUnmutedCollect = await trace();
  await holdKeys(['ArrowRight', 'ArrowUp'], 820);
  await sleep(160);
  const afterUnmutedCollect = await trace();
  evidence.unmuteEffect = {
    unmuteSignal: m2Signal, restartSignal: r2Signal,
    before: beforeUnmutedCollect, after: afterUnmutedCollect,
    unmutedCollectCollectedOne: afterUnmutedCollect.collected >= 1,
    unmutedCollectSoundDelta: afterUnmutedCollect.soundEvents - beforeUnmutedCollect.soundEvents,
    language: afterUnmutedCollect.language, variant: afterUnmutedCollect.variant, muted: afterUnmutedCollect.muted,
  };
  evidence.checks.unmuteRestoresNewSound = afterUnmutedCollect.muted === false && afterUnmutedCollect.collected >= 1 &&
    afterUnmutedCollect.soundEvents > beforeUnmutedCollect.soundEvents;

  // ---- leave the keyboard-visible settings back at defaults ---------------
  await keys.releaseAll();
  const l2Signal = await tapKey('l', 80);           // ar -> en
  await sleep(120);
  const afterL2 = await trace();
  const v2Signal = await tapKey('v', 80);           // twilight -> classic (fresh run)
  await sleep(140);
  const afterV2 = await trace();
  evidence.revertedSettings = { afterL2, afterV2, l2Signal, v2Signal };

  // -------------------------------------------------------------- checks ---
  evidence.keyboard = evidence.keyboard || {};
  evidence.keyboard.engine = 'Playwright page.keyboard.down/up (real CDP key events) on the focused Godot canvas';
  evidence.keyboard.stateMutation = 'none — only window.__shallGodotReferenceTrace was read';
  evidence.keyboard.levels = levelRuns;
  evidence.keyboard.keyStats = statsSnapshot();
  evidence.keyboard.keyEventsTotal = keyStats.events.total;
  evidence.keyboard.heldKeysAtEnd = [...keys.down];

  evidence.console = {
    messageCount: consoleMessages.length,
    errorCount: consoleErrors.length,
    errors: consoleErrors,
    pageErrors,
    failedRequests,
    godotLogLines: consoleMessages.filter((m) => m.type === 'log' && /SHALL_GODOT|Godot Engine|Build configuration/.test(m.text)).map((m) => m.text),
    tail: consoleMessages.slice(-25),
  };
  evidence.checks.zeroConsoleErrors = consoleErrors.length === 0 && pageErrors.length === 0;
  evidence.checks.noFailedRequests = failedRequests.length === 0;

  const required = [
    'allThreeLevelsCompletedByKeyboard', 'allComplete', 'reloadPreservesAllComplete', 'nReplayReset',
    'arrowKeyMovedAfterReplay', 'rRestart', 'vToggleVariant', 'lToggleLanguage', 'mToggleMute',
    'settingsPersistAcrossReload', 'zeroConsoleErrors',
  ];
  const optional = ['muteSuppressesNewSound', 'unmuteRestoresNewSound', 'noFailedRequests', 'wasdDMoved', 'wasdWMoved'];
  evidence.requiredChecks = required;
  evidence.optionalChecks = optional;
  evidence.failedRequiredChecks = required.filter((k) => evidence.checks[k] !== true);
  evidence.failedOptionalChecks = optional.filter((k) => evidence.checks[k] !== true);
  evidence.pass = evidence.failedRequiredChecks.length === 0;
  evidence.summary = {
    pass: evidence.pass,
    completedLevels: levelRuns.map((l) => ({ levelId: l.levelId, outcome: l.outcome, durationMs: l.durationMs, stumbles: l.stumbles.length, waitRequestedMs: l.waitRequestedMs, tracePolls: l.tracePolls })),
    stumblesTotal: levelRuns.reduce((n, l) => n + l.stumbles.length, 0),
    allCompleteTrace: { status: allCompleteTrace.status, completed: allCompleteTrace.completed, done: allCompleteTrace.done, level: allCompleteTrace.level, collected: allCompleteTrace.collected, total: allCompleteTrace.total, stumbles: allCompleteTrace.stumbles },
    failedRequiredChecks: evidence.failedRequiredChecks,
    failedOptionalChecks: evidence.failedOptionalChecks,
    consoleErrorCount: consoleErrors.length,
    pageErrorCount: pageErrors.length,
    keyEventsTotal: keyStats.events.total,
  };
} catch (error) {
  evidence.error = String(error?.stack || error);
  evidence.pass = false;
  evidence.summary = { ...(evidence.summary || {}), pass: false, error: String(error?.message || error) };
  try {
    evidence.console = {
      messageCount: consoleMessages.length,
      errorCount: consoleErrors.length,
      errors: consoleErrors,
      pageErrors,
      failedRequests,
      godotLogLines: consoleMessages.filter((m) => m.type === 'log' && /SHALL_GODOT|Godot Engine|Build configuration/.test(m.text)).map((m) => m.text),
      tail: consoleMessages.slice(-25),
    };
  } catch { /* ignore */ }
  try {
    if (page && keys) evidence.heldKeysAtCleanup = [...keys.down];
  } catch { /* ignore */ }
} finally {
  cleanupPageOutcome();
  try { await keys?.releaseAll(); } catch { /* ignore */ }
  try { await context?.close(); } catch { /* ignore */ }
  try { await browser?.close(); } catch { /* ignore */ }
  if (server) {
    try { server.kill('SIGTERM'); } catch { /* ignore */ }
    const exited = await Promise.race([
      new Promise((resolveExit) => server.once('exit', () => resolveExit(true))),
      sleep(2500).then(() => false),
    ]);
    if (!exited) { try { server.kill('SIGKILL'); } catch { /* ignore */ } }
  }
  evidence.runtime = { stdoutTail: serverLogs.stdout.slice(-1500), stderrTail: serverLogs.stderr.slice(-1500) };
  if (dataDir) {
    if (!envFlag(process.env.KEEP_QA_DATA)) {
      try {
        rmSync(dataDir, { recursive: true, force: true });
        evidence.isolation = { ...(evidence.isolation || {}), dataDirRemoved: true };
      } catch (err) {
        evidence.isolation = { ...(evidence.isolation || {}), dataDirRemoved: false, removeError: String(err) };
      }
    } else {
      evidence.isolation = { ...(evidence.isolation || {}), dataDirRemoved: false, keptByEnv: true };
    }
  }
  evidence.screenshots = screenshots;
  evidence.finishedAt = nowIso();
  try {
    writeFileSync(EVIDENCE_PATH, JSON.stringify(evidence, null, 2) + '\n');
  } catch (err) {
    console.error('failed to write evidence:', err);
    process.exitCode = 1;
  }
  const summaryForLog = {
    pass: evidence.pass,
    checks: evidence.checks,
    failedRequiredChecks: evidence.failedRequiredChecks,
    failedOptionalChecks: evidence.failedOptionalChecks,
    levels: evidence.summary?.completedLevels,
    keyEventsTotal: evidence.summary?.keyEventsTotal,
    consoleErrorCount: consoleErrors.length,
    error: evidence.summary?.error ?? null,
    evidence: relative(ROOT, EVIDENCE_PATH),
  };
  console.log(JSON.stringify(summaryForLog, null, 2));
  process.exitCode = evidence.pass ? 0 : 1;
}
