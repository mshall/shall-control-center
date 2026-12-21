// Full synthetic application-state backup → verify → isolated restore evidence.
//
// The heavy lifting lives in scripts/verify-backup-roundtrip.mjs so the same drill
// produces the committed reports/evidence JSON+MD. This test asserts the result:
// every user table (all migrations, every table seeded non-empty) must match by row
// count and full-table content hash, negative paths must reject, and createApp must
// come up against the restored DB and answer real API queries with the synthetic data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runRoundtrip } from '../../../scripts/verify-backup-roundtrip.mjs';

test('synthetic full application state: encrypted backup → verify → isolated restore → restored app', async (t) => {
  const evidence = await runRoundtrip();

  await t.test('fixture seeds every table non-empty on the current schema (base: 58 tables / 12 migrations)', () => {
    assert.equal(evidence.verdict, 'verified', `failed checks: ${evidence.failedChecks.join(', ')}`);
    assert.deepEqual(evidence.failedChecks, []);
    // Base f01ae33 has 58 tables and 12 migrations; later migrations may add more.
    // The invariant is that every current table is seeded and compared, whatever the count.
    assert.ok(evidence.fixture.tablesSeeded >= 58);
    assert.ok(evidence.fixture.migrationCount >= 12);
    assert.equal(Object.keys(evidence.fixture.rowCountByTable).length, evidence.fixture.tablesSeeded);
    for (const [table, rows] of Object.entries(evidence.fixture.rowCountByTable)) {
      assert.ok(rows > 0, `${table} must have at least one seeded row`);
    }
    assert.equal(evidence.fixture.totalRows,
      Object.values(evidence.fixture.rowCountByTable).reduce((sum, n) => sum + n, 0));
    assert.ok(evidence.fixture.totalRows >= 93);
    assert.equal(evidence.fixture.sourceAttachmentFileExists, true);
    assert.equal(evidence.fixture.promptEvidence.steps, 4);
    // The in-memory passphrase must never be part of the evidence output.
    assert.equal(/\bpassphrase"\s*:\s*"([A-Za-z0-9_-]{20,})"/.test(JSON.stringify(evidence)), false);
  });

  await t.test('backup archive is encrypted and verifyBackup reports a complete manifest', () => {
    assert.equal(evidence.backup.magicOk, true);
    assert.ok(evidence.backup.archiveBytes > evidence.fixture.sourceDbFileBytes);
    assert.equal(evidence.backup.archiveFileBytes, evidence.backup.archiveBytes);
    assert.deepEqual(evidence.backup.leftoverSnapshotFiles, [], 'successful backup must remove its snapshot');
    assert.equal(evidence.backup.plaintextMarkersAbsent, true);
    assert.equal(evidence.verify.ok, true);
    assert.equal(evidence.verify.manifestTablesMatchSource, true);
    assert.equal(evidence.verify.manifestTablesCount, evidence.fixture.tablesSeeded);
    assert.equal(evidence.verify.manifestMigrationsMatchSource, true);
    assert.equal(evidence.verify.manifestCountsMatchSource, true);
    for (const key of [
      'projects', 'repositories', 'work_items', 'devices', 'models',
      'knowledge_records', 'checkpoints', 'approvals', 'audit_events',
    ]) assert.ok(evidence.verify.manifestCountsKeys.includes(key), `manifest must count ${key}`);
    assert.deepEqual(evidence.verify.manifest.counts, {
      projects: 2, repositories: 2, work_items: 5, devices: 2, models: 1,
      knowledge_records: 1, checkpoints: 1, approvals: 2, audit_events: 1,
    });
    assert.equal(evidence.verify.manifest.foundation.cezar.sha.length, 40);
    assert.equal(evidence.verify.manifest.schema.migrations.length, evidence.fixture.migrationCount);
  });

  await t.test('wrong passphrase, tampering, truncation and inner hash mismatch are rejected without writing a DB', () => {
    for (const name of [
      'wrongPassphrase', 'ciphertextTamper', 'headerTamper', 'truncatedArchive',
      'payloadHashMismatch', 'shortPassphrase',
    ]) {
      assert.equal(evidence.negative[name].rejected, true, `${name} must be rejected`);
      assert.equal(evidence.negative[name].matchedExpectedError, true, `${name} must fail for the expected reason`);
    }
    for (const name of ['wrongPassphraseRestore', 'tamperedRestore']) {
      assert.equal(evidence.negative[name].rejected, true, `${name} must be rejected`);
      assert.equal(evidence.negative[name].wroteDatabase, false, `${name} must not write a database`);
      assert.equal(evidence.negative[name].createdTargetDir, false, `${name} must not create the target dir`);
    }
    assert.equal(evidence.negative.originalArchiveUnchanged, true);
    assert.equal(evidence.negative.wrongPassphrase.error, 'Unsupported state or unable to authenticate data');
    assert.equal(evidence.negative.ciphertextTamper.error, 'Unsupported state or unable to authenticate data');
    assert.equal(evidence.negative.headerTamper.error, 'not a shall backup archive');
    assert.equal(evidence.negative.payloadHashMismatch.error, 'backup payload hash mismatch');
    assert.equal(evidence.negative.shortPassphrase.error,
      'backup passphrase must be at least 12 characters (and must be stored off-device)');
  });

  await t.test('restoreBackup writes a byte-identical, integrity-clean database with every migration', () => {
    assert.equal(evidence.restore.startsWithSqliteHeader, true);
    assert.equal(evidence.restore.dbSha256MatchesBackup, true);
    assert.equal(evidence.restore.dbBytesMatchBackup, true);
    assert.equal(evidence.restore.dbSha256UnchangedByReadOnlyChecks, true);
    assert.equal(evidence.restore.dbSha256, evidence.backup.dbSha256);
    assert.equal(evidence.restore.fileBytes, evidence.fixture.sourceDbFileBytes);
    assert.equal(evidence.restore.migrations, evidence.fixture.migrationCount);
    assert.deepEqual(evidence.restore.migrationVersions, evidence.verify.manifest.schema.migrations);
    assert.equal(evidence.restore.integrityCheck, 'ok');
    assert.equal(evidence.restore.foreignKeyViolations, 0);
  });

  await t.test('table-by-table: every table\'s row count, columns and content SHA-256 hashes match', () => {
    const cmp = evidence.tableComparison;
    assert.equal(cmp.comparedTables, evidence.fixture.tablesSeeded);
    assert.equal(cmp.allMatch, true);
    assert.deepEqual(cmp.mismatchedTables, []);
    assert.equal(cmp.tables.length, evidence.fixture.tablesSeeded);
    assert.equal(cmp.totalRows, evidence.fixture.totalRows);
    assert.ok(cmp.totalRows >= 93);
    for (const row of cmp.tables) {
      assert.equal(row.match, true, `${row.table} must match`);
      assert.equal(row.rowCountMatch, true, `${row.table} row count`);
      assert.equal(row.contentHashMatch, true, `${row.table} content hash`);
      assert.equal(row.columnsMatch, true, `${row.table} columns`);
      assert.equal(row.sourceRows, row.restoredRows);
      assert.equal(row.sourceContentSha256, row.restoredContentSha256);
      assert.match(row.restoredContentSha256, /^[0-9a-f]{64}$/);
      assert.equal(row.restoredRows, evidence.fixture.rowCountByTable[row.table]);
    }
  });

  await t.test('critical rows/values survive: prompts/conversations, settings, approvals/audit, agents/handoffs, evidence', () => {
    assert.equal(evidence.critical.allPassed, true);
    assert.deepEqual(evidence.critical.mismatches, []);
    assert.ok(evidence.critical.comparedKeys >= 16);
    const v = evidence.critical.values;

    assert.deepEqual(v.projects.map((p) => p.id), ['p_alpha', 'p_beta']);
    assert.equal(v.projects.find((p) => p.id === 'p_alpha').name, 'Synthetic Alpha Project');

    const run = v.promptRuns.find((r) => r.id === 'pr_syn_1');
    assert.equal(run.status, 'completed');
    assert.equal(run.output_text, 'Synthetic Alpha response: 3 checks passed ✓ — restored intact.');
    assert.equal(run.steps.length, 4);
    assert.equal(run.steps[0].label, 'Queued');
    assert.equal(run.steps[3].label, 'Complete');
    assert.equal(run.context.conversation, 'conv_syn_alpha');
    const ctx = v.executionContexts.find((c) => c.prompt_run_id === 'pr_syn_1');
    assert.equal(ctx.conversation_id, 'conv_syn_alpha');
    assert.equal(ctx.session_id, 'sess_syn_alpha');
    assert.equal(ctx.context_hash, evidence.fixture.promptEvidence.contextHash);
    const failedRun = v.promptRuns.find((r) => r.id === 'pr_syn_2');
    assert.equal(failedRun.status, 'failed');
    assert.equal(failedRun.error, 'synthetic failure for coverage');

    assert.deepEqual(v.workforceSettings.active_project.value, { id: 'p_alpha' });
    assert.deepEqual(v.workforceSettings.concurrency.value, {
      initial: 3, normalTarget: 6, advancedTarget: [8, 12], ceiling: 20,
    });
    assert.deepEqual(v.workforceSettings.synthetic_backup_marker.value, {
      token: 'marker-42', note: 'custom setting that must survive restore',
    });

    assert.deepEqual(v.approvals.map((a) => [a.id, a.status]), [['ap_approved', 'approved'], ['ap_pending', 'pending']]);
    assert.equal(v.auditEvents[0].action, 'synthetic.backup.fixture_created');
    assert.equal(v.auditEvents[0].payload.unicode, '✓');

    assert.deepEqual(v.agentIntegrations.map((a) => [a.agent_key, a.selected, a.enabled]), [
      ['synthetic-cli', 1, 1], ['synthetic-cli-off', 1, 0], ['synthetic-cli-unselected', 0, 0],
    ]);
    assert.deepEqual(v.agentAvailability.map((a) => [a.project_id, a.agent_key, a.enabled]), [
      ['p_alpha', 'synthetic-cli', 1], ['p_alpha', 'synthetic-cli-off', 1], ['p_beta', 'synthetic-cli', 0],
    ]);
    assert.deepEqual(v.handoffs.map((h) => [h.id, h.status]), [['ho_imported', 'imported'], ['ho_ready', 'ready']]);
    assert.equal(v.handoffs.find((h) => h.id === 'ho_imported').result_text, 'Imported synthetic result ✓');

    assert.equal(v.attachments.length, 1);
    assert.equal(v.attachments[0].sha256, evidence.fixture.attachment.sha256);
    assert.equal(v.attachments[0].prompt_run_id, 'pr_syn_1');
    assert.equal(v.checkpoints[0].summary.testsPassed, 3);
    assert.equal(v.checkpoints[0].changedFiles.length, 2);
    assert.match(v.knowledge[0].content_hash, /^[0-9a-f]{64}$/);
    assert.equal(v.workItems.find((w) => w.id === 'wi_deleted').deleted_at, '2026-12-20T11:00:00.000Z');
    assert.equal(v.workItems.find((w) => w.id === 'wi_child').parent_id, 'wi_epic');
  });

  await t.test('restored app boots, migrates cleanly, and serves synthetic state via HTTP', () => {
    const app = evidence.restoredApp;
    assert.equal(app.instantiated, true);
    assert.equal(app.health.status, 200);
    assert.equal(app.health.bodyStatus, 'ok');
    assert.equal(app.health.app, 'Shall Control Center');
    assert.equal(app.readiness.status, 200);
    assert.equal(app.readiness.ready, true);
    assert.equal(app.readiness.migrations.length, evidence.fixture.migrationCount);
    assert.equal(app.projects.status, 200);
    assert.equal(app.projects.count, 2);
    assert.equal(app.projects.activeProjectId, 'p_alpha');
    assert.equal(app.projects.alphaActive, true);
    assert.equal(app.projects.betaActive, false);
    assert.equal(app.prompts.status, 200);
    assert.equal(app.prompts.runCount, 1);
    assert.equal(app.prompts.promptTextMatches, true);
    assert.equal(app.prompts.outputMatches, true);
    assert.equal(app.prompts.stepsCount, 4);
    assert.equal(app.prompts.stepsMatch, true);
    assert.equal(app.prompts.attachmentMetadataCount, 1);
    assert.equal(app.prompts.attachmentMetadataMatches, true);
    assert.equal(app.prompts.betaFailedRunStillPresent, true);
    assert.equal(app.prompts.betaConversationRestored, true);
    assert.equal(app.prompts.alphaConversationRestored, true);
    assert.equal(app.workforce.status, 200);
    assert.equal(app.workforce.concurrencyMatches, true);
    assert.equal(app.workforce.automationMatches, true);
    assert.deepEqual(app.workforce.activeProjectSetting, { id: 'p_alpha' });
    assert.deepEqual(app.workforce.customMarkerSetting, { token: 'marker-42', note: 'custom setting that must survive restore' });
    assert.equal(app.agentIntegrations.status, 200);
    assert.equal(app.agentIntegrations.selectionMatches, true);
    assert.equal(app.agentIntegrations.syntheticCli.selected, true);
    assert.equal(app.agentIntegrations.syntheticCli.enabled, true);
    assert.equal(app.agentIntegrations.syntheticCliOffSelected, true);
    assert.equal(app.agentIntegrations.syntheticCliOffEnabled, false);
    assert.equal(app.handoffs.status, 200);
    assert.equal(app.handoffs.count, 2);
    assert.equal(app.handoffs.statusesMatch, true);
    assert.equal(app.handoffs.readyStatus, 'ready');
    assert.equal(app.handoffs.importedStatus, 'imported');
    assert.equal(app.stateSummary.status, 200);
    assert.equal(app.stateSummary.projects, 2);
    assert.equal(app.stateSummary.workItems, 4); // 5 total work items, 1 soft-deleted
    // Boot is not read-only (idempotent seeding) — the raw restored DB was compared before boot.
    assert.equal(app.bootMutatedRestoredDb, true);
    assert.deepEqual(app.bootChangedTables, []);
    assert.ok(app.bootAddedRowCounts.agent_roles > 0);
  });

  await t.test('attachment metadata is restored but attachment bytes are NOT in the backup (documented gap)', () => {
    assert.equal(evidence.attachments.metadataRowsInBackup, 1);
    assert.equal(evidence.attachments.metadataRestored, true);
    assert.equal(evidence.attachments.bytesIncludedInBackup, false);
    assert.equal(evidence.attachments.bytesStillAtOriginalSourcePath, true);
    assert.equal(evidence.restoredApp.attachmentFetchAfterRestore.status, 410);
    assert.equal(evidence.restoredApp.attachmentFetchAfterRestore.error, 'file bytes missing on disk');
  });

  await t.test('retention keeps the newest 3 of 5 archives and they still verify', () => {
    assert.equal(evidence.retention.passed, true);
    assert.equal(evidence.retention.createdIds.length, 5);
    assert.equal(evidence.retention.remainingFiles.length, 3);
    assert.equal(evidence.retention.removedIds.length, 2);
    assert.equal(evidence.retention.listBackupsCount, 3);
    assert.equal(evidence.retention.newestArchiveStillVerifies, true);
    assert.deepEqual(evidence.retention.leftoverSnapshotFiles, []);
  });

  await t.test('addressed defects are fixed; remaining limitations are recorded', () => {
    assert.equal(evidence.defects.length, 2);
    assert.equal(evidence.defects[0].id, 'BACKUP-DEF-02');
    assert.equal(evidence.defects[0].observed.bytesIncludedInBackup, false);
    assert.ok(evidence.defects.some((d) => d.id === 'BACKUP-DEF-04'));
    assert.deepEqual(evidence.negative.shortPassphrase.residualFiles, []);
    assert.deepEqual(evidence.negative.shortPassphrase.residualSnapshotFiles, []);
    assert.equal(evidence.hardening.shortPassphraseLeftNoSnapshot, true);
    assert.equal(evidence.hardening.passphraseValidatedBeforeFilesystemWrites, true);
    const manifestGap = evidence.defects.find((d) => d.id === 'BACKUP-DEF-04');
    assert.equal(manifestGap.observed.manifestCountsKeyCount, 9);
    assert.ok(manifestGap.observed.tablesInManifest >= 58);
    assert.ok(evidence.limitations.length > 0);
  });

});
