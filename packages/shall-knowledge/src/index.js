// shall-knowledge — provider-independent engineering memory (spec §86–§88).
// Knowledge is structured, portable, versioned, validated and recoverable.
// It lives in the canonical store — never in a provider's conversation history.

import { createHash, randomUUID } from 'node:crypto';
export * from './governance.js';

/** §87 standardized project engineering context categories. */
export const CONTEXT_CATEGORIES = Object.freeze([
  'product_context',        // overview, objectives, scope, requirements, roadmap, constraints, glossary
  'architecture',           // system design, components, contracts, dependencies
  'data_model',             // schemas, migrations, retention
  'api_contracts',          // endpoints, payloads, versioning
  'quality_standards',      // coding standards, review rules, test policy
  'delivery',               // CI/CD, environments, release process
  'operations',             // runbooks, monitoring, incident response
  'decisions',              // ADRs and their consequences
  'security_governance',    // classifications, policies, threat notes
  'recovery',               // backup/restore, DR procedures, RPO/RTO
]);

const CLASSES = ['public', 'internal', 'confidential', 'highly_confidential', 'restricted'];

function hash(content) { return createHash('sha256').update(content).digest('hex'); }

export class KnowledgeService {
  constructor(db) {
    if (!db) throw new Error('KnowledgeService requires a store handle');
    this.db = db;
  }

  /**
   * Upsert a knowledge record. Versioning: doc_version auto-increments per
   * (project, category, source_uri) lineage; content_hash guards integrity.
   * Records start unverified — verification is a separate explicit act (§163).
   */
  upsert({ projectId, category, content, sourceUri = null, repositoryId = null, gitRev = null, classification = 'internal' }) {
    if (!CONTEXT_CATEGORIES.includes(category)) throw new Error(`unknown context category: ${category}`);
    if (!CLASSES.includes(classification)) throw new Error(`invalid classification: ${classification}`);
    if (!content?.trim()) throw new Error('content is required');
    const contentHash = hash(content);
    const lineage = this.db.prepare(
      'SELECT * FROM knowledge_records WHERE project_id = ? AND category = ? AND IFNULL(source_uri, \'\') = IFNULL(?, \'\') ORDER BY created_at DESC LIMIT 1'
    ).get(projectId, category, sourceUri);
    if (lineage && lineage.content_hash === contentHash) {
      return { id: lineage.id, docVersion: lineage.doc_version, changed: false }; // idempotent
    }
    const docVersion = lineage ? String(Number(lineage.doc_version ?? 1) + 1) : '1';
    const id = `kr_${randomUUID().slice(0, 8)}`;
    this.db.prepare(
      `INSERT INTO knowledge_records (id, project_id, repository_id, category, content, source_uri, git_rev, doc_version, content_hash, classification, verification_status, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?, 'unverified', strftime('%Y-%m-%dT%H:%M:%fZ','now'))`
    ).run(id, projectId, repositoryId, category, content, sourceUri, gitRev, docVersion, contentHash, classification);
    return { id, docVersion, changed: true };
  }

  /** Mark a record verified — requires evidence, never self-attested. */
  verify(id, { evidence }) {
    if (!evidence?.trim()) throw new Error('verification requires evidence (spec §163)');
    const r = this.db.prepare('SELECT id FROM knowledge_records WHERE id = ?').get(id);
    if (!r) throw new Error(`knowledge record not found: ${id}`);
    this.db.prepare("UPDATE knowledge_records SET verification_status = 'verified', verified_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(id);
    this.db.prepare('INSERT INTO audit_events (id, action, payload_json) VALUES (?,?,?)')
      .run(`ae_${randomUUID().slice(0, 8)}`, 'knowledge.verified', JSON.stringify({ id, evidence }));
    return { id, verificationStatus: 'verified' };
  }

  list({ projectId, category = null }) {
    return category
      ? this.db.prepare('SELECT * FROM knowledge_records WHERE project_id = ? AND category = ? ORDER BY category, created_at DESC').all(projectId, category)
      : this.db.prepare('SELECT * FROM knowledge_records WHERE project_id = ? ORDER BY category, created_at DESC').all(projectId);
  }

  /** §87/§88: export the full project context as a portable, self-validating package. */
  exportPackage(projectId) {
    const records = this.list({ projectId });
    const pkg = {
      format: 'shall-context-package',
      version: 1,
      projectId,
      exportedAt: new Date().toISOString(),
      records: records.map((r) => ({
        category: r.category, content: r.content, sourceUri: r.source_uri, gitRev: r.git_rev,
        docVersion: r.doc_version, contentHash: r.content_hash, classification: r.classification,
        verificationStatus: r.verification_status,
      })),
    };
    pkg.packageHash = hash(JSON.stringify(pkg.records));
    return pkg;
  }

  /** Import with integrity validation — tampered records are rejected, not imported. */
  importPackage(projectId, pkg) {
    if (pkg?.format !== 'shall-context-package' || pkg.version !== 1) throw new Error('unsupported package format');
    if (hash(JSON.stringify(pkg.records)) !== pkg.packageHash) throw new Error('package hash mismatch — refusing tampered package');
    let imported = 0, unchanged = 0;
    for (const r of pkg.records) {
      if (hash(r.content) !== r.contentHash) throw new Error(`record integrity failure in category ${r.category}`);
      const res = this.upsert({ projectId, category: r.category, content: r.content, sourceUri: r.sourceUri, gitRev: r.gitRev, classification: r.classification });
      if (res.changed) {
        imported++;
        if (r.verificationStatus === 'verified') this.verify(res.id, { evidence: `imported from package ${pkg.packageHash.slice(0, 12)} (verified at source)` });
      } else unchanged++;
    }
    return { imported, unchanged, total: pkg.records.length };
  }

  /** Coverage report: which §87 categories exist and how much is verified. */
  coverage(projectId) {
    const records = this.list({ projectId });
    return CONTEXT_CATEGORIES.map((category) => {
      const inCat = records.filter((r) => r.category === category);
      return {
        category,
        records: inCat.length,
        verified: inCat.filter((r) => r.verification_status === 'verified').length,
        status: inCat.length === 0 ? 'missing' : inCat.some((r) => r.verification_status === 'verified') ? 'verified' : 'unverified',
      };
    });
  }
}
