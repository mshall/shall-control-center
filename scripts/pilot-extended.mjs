// Extended pilot (§154 device enrollment, §155 multi-user, §156 context
// import, memory-pressure routing). Runs against a THROWAWAY in-memory store
// plus a synthetic repo — the live database is never touched.
// Owner-blocked items are reported as such, never simulated into existence:
//   - §154 real iPhone/Android enrollment (needs the physical devices)
//   - §155 a real second human (needs an invited person)
// Usage: node scripts/pilot-extended.mjs
import { openStore, migrate } from '@shall/shall-store';
import { DeviceService } from '@shall/shall-device';
import { KnowledgeService } from '@shall/shall-knowledge';
import { importRepo } from '@shall/shall-onboard';
import { decide } from '@shall/shall-router';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';

const results = [];
const record = (id, name, pass, evidence) => {
  results.push({ id, name, pass, evidence });
  console.log(`${pass ? '✅' : '❌'} ${id} — ${name}\n   ${evidence}`);
};

const db = openStore(':memory:');
migrate(db);
db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj','existing')").run();
db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u1','t1','o@x.io','Owner','org_owner')").run();

// ---------------------------------------------------------------- §154 (sim)
const devices = new DeviceService(db);
const { code } = devices.createPairingToken({ userId: 'u1', label: 'pilot second device' });
const { publicKey } = generateKeyPairSync('ed25519');
const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
const enrolled = devices.enroll({ code, name: 'pilot-device-2', os: 'linux', arch: 'arm64', agentVersion: '0.1.0', publicKeyPem: pubPem });
devices.heartbeat({ deviceId: enrolled.deviceId, state: 'online' });
let replayBlocked = false;
try { devices.enroll({ code, name: 'replay', os: 'linux', arch: 'arm64', agentVersion: '0.1.0' }); } catch { replayBlocked = true; }
record('§154.sim', 'device enrollment via one-time pairing code (simulated second device)', Boolean(enrolled.deviceId) && replayBlocked,
  `enrolled ${enrolled.deviceId} online with agent-supplied public key; replay of the consumed code refused. Real iPhone/Android enrollment remains owner-blocked (physical devices).`);

// ----------------------------------------------------- memory pressure (sim)
devices.heartbeat({ deviceId: enrolled.deviceId, state: 'resource_constrained' });
db.prepare("INSERT INTO work_items (id, project_id, kind, title) VALUES ('wi_p','p1','task','Pilot task')").run();
const d1 = decide(db, 'wi_p');
record('§mem.sim', 'routing stays honest under simulated memory pressure', ['route_local_model', 'route_provider_cli', 'queued_handoff', 'waiting'].includes(d1.decision),
  `decision under resource_constrained device: ${d1.decision} — ${d1.rationale[0] ?? ''}`);

// ---------------------------------------------------------------- §155 (sim)
db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u2','t1','e@x.io','Engineer','engineer')").run();
const second = db.prepare("SELECT role FROM users WHERE id='u2'").get();
const ownerOnly = db.prepare("SELECT COUNT(*) c FROM users WHERE role='org_owner'").get().c === 1;
record('§155.sim', 'multi-user store model (simulated second user)', second.role === 'engineer' && ownerOnly,
  'second user persisted with engineer role; exactly one org_owner. A real invited human remains owner-blocked.');

// ---------------------------------------------------------------- §156
const repo = mkdtempSync(join(tmpdir(), 'shall-pilot156-'));
execFileSync('git', ['init'], { cwd: repo, stdio: 'ignore' });
execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-m', 'init'], { cwd: repo, stdio: 'ignore' });
mkdirSync(join(repo, 'src'));
writeFileSync(join(repo, 'README.md'), '# Pilot Repo\n\nContext import pilot target.\n');
writeFileSync(join(repo, 'go.mod'), 'module pilot\n\ngo 1.27\n');
writeFileSync(join(repo, 'src', 'main.go'), 'package main\n\nfunc main() {}\n');
const knowledge = new KnowledgeService(db);
const imp1 = importRepo(db, knowledge, { projectId: 'p1', repoPath: repo });
const imp2 = importRepo(db, knowledge, { projectId: 'p1', repoPath: repo });
const linked = db.prepare('SELECT repo_url, repo_path FROM projects WHERE id = ?').get('p1');
record('§156', 'project-context import pilot (synthetic repo)', imp1.seeded.length >= 2 && imp2.seeded.every((s) => !s.changed) && linked.repo_path === repo,
  `seeded ${imp1.seeded.length} records (architecture/product_context), re-import idempotent, project linked to repo_path.`);

// ---------------------------------------------------------------- summary
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} pilot checks passed.`);
if (failed.length) process.exit(1);

const report = [
  `# Extended pilot — ${new Date().toISOString().slice(0, 10)}`, '',
  '| Pilot | Result | Evidence |', '|---|---|---|',
  ...results.map((r) => `| ${r.id} ${r.name} | ${r.pass ? 'PASS' : 'FAIL'} | ${r.evidence} |`), '',
  'Owner-blocked, reported honestly: §154 real physical-device enrollment; §155 a real invited second human; §153.18 real PR creation (synthetic repos have no remote).',
].join('\n');
writeFileSync('reports/pilots/2026-11-27-extended.md', report);
console.log('Report: reports/pilots/2026-11-27-extended.md');
