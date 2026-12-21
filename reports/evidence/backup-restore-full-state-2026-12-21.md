# Backup / restore full-application-state evidence

Generated: **2026-12-21T03:34:34.971Z** by `scripts/verify-backup-roundtrip.mjs`.

## Verdict: `VERIFIED`

- Checks passed: **37/37**
- Tables compared: **58/58** matched (row count + all-column content SHA-256); **93** rows total.
- Migrations: 12 (`0001_init`, `0002_device`, `0003_discovery`, `0004_soft_delete`, `0005_routing`, `0006_notifications`, `0007_project_repo`, `0008_attachments`, `0009_workforce`, `0010_prompt_runs`, `0011_safe_execution`, `0012_agent_discovery_handoff`)
- Critical domain row sets compared: **16/16** matched
- Verified backup DB SHA-256: `d9dcc959c3edf9cd8f3dce47798e524ea664ecddb9c3b982e9b9404ea0da4e2c`
- Archive: 892023 bytes; restored DB: 667648 bytes
- Label: **VERIFIED_TEST (synthetic fixture, isolated temp dirs)** with recorded defects/gaps — not off-device, live or rollback evidence.

## Harness / scope

- Branch at run: `swarm/backup-restore-evidence` · HEAD at run: `f01ae33444e46459cc6af95e6d41ac59f9fd1a7c` · base: `f01ae33`
- Node v24.15.0 · darwin/arm64 · node:sqlite (built-in)
- Passphrase: random 32-byte base64url generated in memory per run; never persisted or logged
- Temp state: mkdtemp under the OS temp directory, removed before exit (no repo data, no live data)
- Timings (ms): seed 58.85, backup 50.824, verify 36.148, restore 72.87, app boot 30.97, retention 277.914, total 933.185

## Fixture coverage

Seeded 58 tables, 93 rows, 12 migrations. Every table was non-empty before backup (seed invariant checked by the runner). Source state digest: `8c614d441884b94da771cd4e9a203f3163d655dc39ec8d2e6eb233719a246e1c`.

Synthetic state includes tenants/users/orgs/workspaces, two projects, repositories/worktrees, devices/telemetry, providers/models/scores/installations/benchmarks, work items (parent/child, blocked, soft-deleted), transitions/evidence, spending/approvals/audit/notifications, checkpoints, knowledge, context packages, leases/routing, workforce catalogue/settings (`active_project`, `concurrency`, `automation`, custom marker), prompt runs with steps + output, execution contexts with conversation ids, attachments metadata, agent integrations (selected/enabled/off/unselected), project availability, ready/imported handoffs, task leases, and backup/recovery bookkeeping rows.

### Prompt + conversation evidence

- prompt_run `pr_syn_1`: 4 steps; output: "Synthetic Alpha response: 3 checks passed ✓ — restored intact."
- conversation id: `conv_syn_alpha`; execution context hash: `89b8a85b5e6148a45eb9534cb466ae1cf63b1f506b5ac45cf80da5a45ec052a9`

## Table-by-table comparison (source DB vs raw restored DB)

| Table | Source rows | Restored rows | Content SHA-256 (source = restored) | Match |
|---|---:|---:|---|---|
| `agent_assignments` | 1 | 1 | `e5a872611f74ab8dca27647109c83f4b90b4f7357109723147c929f5e0463aa4` | yes |
| `agent_definitions` | 1 | 1 | `da7e099d69bb5e1c55585b7f1e59ed547407089acd27036c3d1d9d8c99705296` | yes |
| `agent_events` | 1 | 1 | `c6b7126c0805f8a8babda295cd6b4fe98bfedc61949af8e3e252197af2435b24` | yes |
| `agent_handoffs` | 2 | 2 | `5e8b83498e06d996dfce35643c9500569e77ab3496dde6f2853b1a61279817c4` | yes |
| `agent_integrations` | 3 | 3 | `676c04ec879c5b4e7dbbab73b7701f8cd78f60b1e3c23868b0eb4899e29ce939` | yes |
| `agent_role_versions` | 1 | 1 | `9c9fdcc8909e02855454f57e356af17d9bb316d378e07783d5ce62186148b342` | yes |
| `agent_roles` | 1 | 1 | `7ec580c2b433354c4d4b57c1d1dbe3e8ea3f29000c05082454c716d9031e31da` | yes |
| `approvals` | 2 | 2 | `f53d97c7509f38f226543e2ea9d2cbdc9a57f4e7c9978673b5044322fd07c521` | yes |
| `attachments` | 1 | 1 | `8bbae905061b211a2f5f35d577ef30e40159a95b42bdd7c417360aea615a9ea9` | yes |
| `audit_events` | 1 | 1 | `2715f49901fd31ac176d7951c5428b6fc37fd4b9b2550619d427fac1056d290e` | yes |
| `backups` | 1 | 1 | `731abbc18555ed8f2efcbed7478dc197690feb71469836ec0a5855aebf43ac9a` | yes |
| `benchmark_definitions` | 1 | 1 | `a4e0b248337b73473436de59c70b2d356405ac3025f3022eab43528ac2dd067c` | yes |
| `benchmark_runs` | 1 | 1 | `df79f75aabe21c1c58235a6554a01b1b1ee5d6116e962500f672515fc5929a12` | yes |
| `checkpoints` | 1 | 1 | `f4c75cf92d86507ecfde3f225d0ba1cf887dce998c30ed793cd4f51c619df3d3` | yes |
| `collab_limits` | 1 | 1 | `84b672561443c2279787297b593cfa6584f6cbee7721d434e86f5de17acc5136` | yes |
| `context_packages` | 1 | 1 | `fb7f46a30fc2552dd33d178ba01f0ec7ec000a08674edebb77cd1ebdb28f7a0f` | yes |
| `cost_records` | 1 | 1 | `edae068bac85406cdf88eee01560d5234dab643849c7069515690e00b178df5c` | yes |
| `departments` | 1 | 1 | `91d62a7e1190d6a453b3b3423f882b27c7efdc33068d5562cfb3a0b8f36612c1` | yes |
| `device_policies` | 1 | 1 | `a2a4e576e5644d8a399d6debf4813741b5bf4a3d56a794ee598e9989781a6e8b` | yes |
| `device_telemetry` | 1 | 1 | `99ac4c404a6d8eeedfd92f9c0c7e7beff33a67c7a5b319da24ef6311b7d2e448` | yes |
| `devices` | 2 | 2 | `011a171cbebaa5292ba147172c8a6a1c70b5ff3df4c0ee33470fae1536042335` | yes |
| `execution_contexts` | 2 | 2 | `0ac9e2bf10a7ae76c54fd573c7ac94c4322a6d4cf001853e1cbdb8ea564b3d73` | yes |
| `fencing_counters` | 1 | 1 | `cba1391b124fe98d61da56b379f94aee9a06ac7aec789f997add9c4298a3c430` | yes |
| `invites` | 1 | 1 | `0219a4620e748eb1fab443f522871c29d1ed5ddb0fbaff88d6c4d2e3e0e86a03` | yes |
| `knowledge_records` | 1 | 1 | `67125d8b38c402fb45e594c65ad8c3d780b73edf98d385bfa1d26f272e7ceb6f` | yes |
| `model_eligibility_audits` | 1 | 1 | `d3d3a76da6dff0225334f6c9190660926b054c217afaccdd3fd05e001c3563cc` | yes |
| `model_installations` | 1 | 1 | `7671a0d250c11580f805f83f2f0a9e7d7ca69ccc9207b15debaf8375732831ec` | yes |
| `model_scores` | 1 | 1 | `7a57f0c1e2edd6fce4ce06844a38776837d8212f80fb23a014d64158dab78aa5` | yes |
| `models` | 1 | 1 | `4199840e6b43e07a320642b64d7d719162d804900d3dbaf3afddfd455962fe5e` | yes |
| `notifications` | 1 | 1 | `490ee8c7141f5e373c2af93cc914de14051b33d540ec7e911ea2054c58f98e33` | yes |
| `org_members` | 2 | 2 | `b1f0ca98fce0d5994da78a12538e57d53d97107b6c103bb4dc26551d629b0aa8` | yes |
| `organizations` | 1 | 1 | `faa2199aac76220dc03c46d45d848abccf00b44101622637d3540ffdbfbb0af5` | yes |
| `pairing_tokens` | 1 | 1 | `12750aabe270643addae393fa73d7a36d66dfc0df1ac75c9cf322550bb32e0fd` | yes |
| `project_agent_availability` | 3 | 3 | `f5cbf7c3af147586f56652c30c4c10fbabc20d25192c0c2f5b8a13a46107b4e3` | yes |
| `project_devices` | 2 | 2 | `ae41508c72803bd7a335772fe0893f1395f03e297382bc531031347a54c76313` | yes |
| `project_teams` | 1 | 1 | `4ff4c3df73c74daed961c088368638ceba5e19ced4e9edca6c55db08faae8e41` | yes |
| `projects` | 2 | 2 | `0628386cd8556999f71657f3b3badd7ce8212808ae8bfdf1100a0462f31107c4` | yes |
| `prompt_runs` | 2 | 2 | `b8fcaacaf871d8aaa9186e1008801935d29fbcf25a1dbd1f5ae6b21b85edb3e6` | yes |
| `providers` | 1 | 1 | `3fb66a99cc3a30e16d61d51c0da143d53372b09f4c0950ff3f315158cea83719` | yes |
| `recovery_tests` | 1 | 1 | `dd1ee6fe67cdea47660672b628dc0637d228420cf5e2df65566365882aa79bd6` | yes |
| `repositories` | 2 | 2 | `86f65e13dab6aa0b724e81c298bae84bca9f9c49af4251ae5d04c8912b6ab317` | yes |
| `routing_decisions` | 1 | 1 | `9b03076533b7146d857567b617e773e9340be5b146e58b0577d6396b74228ec3` | yes |
| `routing_prefs` | 1 | 1 | `d1a694665a844724e12d26189dfca3fbae7c4ec2d75cb47e0a2602644739732f` | yes |
| `schema_migrations` | 12 | 12 | `1dc1fd39cf9b7642744ba2103eec339b33330285ac15e4c7dba73a0eca6d6394` | yes |
| `sessions` | 1 | 1 | `af8cbfb630e44853f8e11c2fe85e5121d969fe4e7e0c3bb27fb1e3fcb58a7a64` | yes |
| `spending_authorizations` | 1 | 1 | `140b139ecd044251b92ed127ae6e3bea4a9ce7c1233aa7a3ec7540ec5267e19f` | yes |
| `spending_policies` | 2 | 2 | `a2a4dc049e7c5841c906cd60b07fc4f6ba387459a8354e5f1e9f1072f725bd21` | yes |
| `stage_transitions` | 2 | 2 | `869f6e51c50c0e7d737b5fcc48927e73c341c957a1b71ee14166cfb8ee536c75` | yes |
| `task_leases` | 1 | 1 | `e3e0f0be8b83e90d72f161a51a672029740ac48df7e3dd492f69c4dabffd9370` | yes |
| `team_templates` | 1 | 1 | `df0a88c47af3a2651678893908e0107c75d56f5943b605b4ee251dffdd77bf06` | yes |
| `tenants` | 1 | 1 | `7c3f734c39046b428ff1eb71c0f4d4414498be614287573355991bc6a30f25bb` | yes |
| `users` | 2 | 2 | `29f64b84bdc4f143d0c805219b0b7a1197a16d9617f821e1d1ff4ee69e3964ab` | yes |
| `work_item_deps` | 1 | 1 | `0f6b0a8217b1b71e855c05002d6952a6433ea41543e777eb63ee506471d777df` | yes |
| `work_items` | 5 | 5 | `4efbed0c9a0f5f7b4c194068f2614742d06904775e086d5f6d665e93b323bcfd` | yes |
| `workforce_settings` | 4 | 4 | `817397c8f0876adbccc057debf1a5dd409ce908213c52af82cf251b3c6c641dc` | yes |
| `workload_targets` | 1 | 1 | `24c545cf7dd0555477acc2a40e60e306dc2cd810e9426e89c679c3560b112a2f` | yes |
| `workspaces` | 1 | 1 | `115e827f3dc6e9ad59418efa2f2dddf94ac0f53d16583ec978e98b4d68d567d4` | yes |
| `worktrees` | 2 | 2 | `e870ce7c1cb6105be8c7e83dc3871650855805275ee7a8ac8129ecb8cac0ae78` | yes |

Row counts and full-table content hashes matched for every table. Full hashes are shown above and in the JSON report.

## Critical rows / values (read back from raw restored DB)

All 16 compared critical row sets matched: `projects`, `workItems`, `promptRuns`, `executionContexts`, `workforceSettings`, `approvals`, `auditEvents`, `agentIntegrations`, `agentAvailability`, `handoffs`, `attachments`, `checkpoints`, `knowledge`, `stageTransitions`, `contextPackages`, `agentEvents`.

- Settings restored: active_project={"id":"p_alpha"}, concurrency={"initial":3,"normalTarget":6,"advancedTarget":[8,12],"ceiling":20}, custom marker={"token":"marker-42","note":"custom setting that must survive restore"}
- Approvals: ap_approved=approved, ap_pending=pending; audit events: synthetic.backup.fixture_created
- Agent integrations: synthetic-cli(selected=1,enabled=1), synthetic-cli-off(selected=1,enabled=0), synthetic-cli-unselected(selected=0,enabled=0)
- Handoffs: ho_imported=imported, ho_ready=ready
- Checkpoint summary: {"summary":"Synthetic verified checkpoint","testsPassed":3,"evidenceHash":"3c5763d016c26246a8b8906f3eacf399cb980b20b7efd076acc4435ffd307789"}
- Knowledge: content hash `4ae3258f5fb53a747f112af72dba994d88cc82d03a586708367d4ef0e0c8359f`; soft-deleted work item: 2026-12-20T11:00:00.000Z

## Negative probes (all must be rejected; no target DB written)

| Probe | Rejected | Error observed |
|---|---|---|
| wrongPassphrase | yes | Unsupported state or unable to authenticate data |
| ciphertextTamper | yes | Unsupported state or unable to authenticate data |
| headerTamper | yes | not a shall backup archive |
| truncatedArchive | yes | Unsupported state or unable to authenticate data |
| payloadHashMismatch | yes | backup payload hash mismatch |
| wrongPassphraseRestore | yes | Unsupported state or unable to authenticate data |
| tamperedRestore | yes | Unsupported state or unable to authenticate data |
| shortPassphrase (createBackup) | yes | backup passphrase must be at least 12 characters (and must be stored off-device) |
| original archive unchanged after probe copies | yes (unchanged) | — |

Wrong-passphrase restore wrote a DB: **false**; tampered restore wrote a DB: **false**.

## Restored app (createApp on restored DB, autoStartScheduler=false)

| Check | Observed |
|---|---|
| createApp instantiated | true (30.97 ms) |
| GET /api/v1/health | 200 · status=ok · app=Shall Control Center |
| GET /api/v1/readiness | 200 · ready=true · migrations=12 |
| GET /api/v1/projects | 200 · count=2 · active=p_alpha · ids=p_alpha, p_beta |
| GET /api/v1/prompts?projectId=p_alpha | 200 · runs=1 · stepsMatch=true · outputMatches=true · attachmentMetadata=1 |
| GET /api/v1/workforce | 200 · concurrencyMatches=true · automationMatches=true |
| GET /api/v1/agent-integrations | 200 · selectionMatches=true |
| GET /api/v1/handoffs?projectId=p_alpha | 200 · count=2 · ready=ready · imported=imported |
| GET /api/v1/attachments/at_syn_1/file | **410** · file bytes missing on disk |
| GET /api/v1/state/summary | 200 · projects=2 · workItems=4 |

Application boot is not read-only: idempotent startup seeding added rows in 7 tables (`agent_roles`+89, `departments`+10, `providers`+5, `routing_prefs`+22, `team_templates`+4, `workforce_settings`+7, `workload_targets`+5). The raw restored DB was hash-compared to the backup and manifest **before** this boot.

## Retention (separate isolated outDir)

Created 5 backups with `keepLast: 3` -> 3 archives remain; `listBackups` returns 3; newest archive still verifies: true; retained: `bkp_2026-12-21T03-34-35-725Z_69031d.shallbak`, `bkp_2026-12-21T03-34-35-768Z_d13705.shallbak`, `bkp_2026-12-21T03-34-35-814Z_9e2128.shallbak`.

## Defects recorded (source not modified by this worker)

### BACKUP-DEF-01 — high — Failed createBackup leaves a plaintext SQLite snapshot in outDir (short-passphrase path)

- Observed: {"call":"createBackup({ dbPath, outDir, passphrase: 'short' })","error":"backup passphrase must be at least 12 characters (and must be stored off-device)","residualFiles":["bkp_2026-12-21T03-34-35-466Z_8cbf8e.snapshot.db"],"residualStartsWithSqliteHeader":true,"residualReadableWithSqlite":true,"residualSampleProjectName":"Synthetic Alpha Project"}
- Source: packages/shall-backup/src/index.js:69-91 — snapshot written at line 75, encryption at line 85 (throws for short passphrase), rmSync(snapshot) only at line 88.
- Suggested fix: Validate the passphrase before VACUUM INTO and unlink the snapshot in a finally/catch block; consider writing snapshots under a restrictive temp dir and refusing to leave plaintext DB files on any failure.

### BACKUP-DEF-02 — medium — Attachment bytes (and every non-DB file) are not part of a backup archive

- Observed: {"attachmentMetadataRowsRestored":1,"metadataRestored":true,"bytesIncludedInBackup":false,"restoredAttachmentHttpGetStatus":410,"restoredAttachmentHttpGetError":"file bytes missing on disk"}
- Source: packages/shall-backup/src/index.js:80-87 — the payload is only { manifest, dbSha256, dbBase64 }. Attachments bytes live under <dataDir>/attachments (apps/local-runtime/src/app.js:588-622) and are not read.
- Suggested fix: Add an explicit attachment-file manifest + encrypted payload (or documented companion backup), with per-file SHA-256 restore verification; until then do not claim full data-directory recovery.

### BACKUP-DEF-03 — low — createBackup never closes the source DatabaseSync handle

- Observed: {"confirmedBy":"code inspection (no observable failure on macOS in this run)"}
- Source: packages/shall-backup/src/index.js:74-75 — const src = new DatabaseSync(dbPath); src.exec(VACUUM INTO ...); no src.close().
- Suggested fix: Close src in a finally block after the snapshot is taken.

### BACKUP-DEF-04 — low — Recovery manifest counts cover only 9 of the 58 backed-up tables and no attachment/file manifest

- Observed: {"manifestCountsKeys":["projects","repositories","work_items","devices","models","knowledge_records","checkpoints","approvals","audit_events"],"manifestCountsKeyCount":9,"tablesInManifest":58,"tablesSeeded":58}
- Source: packages/shall-backup/src/index.js:54-55 — hard-coded nine-table count list.
- Suggested fix: Compute counts for every table in manifest.schema.tables and add a files[] section once files are covered.

### BACKUP-DEF-05 — low — Restore verification is shallow: no PRAGMA integrity_check/foreign_key_check and no manifest-vs-DB cross-check

- Observed: {"libraryVerifyChecks":["magic","AES-GCM auth tag","payload dbSha256"],"libraryRestoreChecks":["schema_migrations row count only"],"drillIndependentChecks":{"integrityCheck":"ok","foreignKeyViolations":0,"tablesCompared":58,"contentHashesMatched":true}}
- Source: packages/shall-backup/src/index.js:93-113 — verifyBackup checks dbSha256, restoreBackup only counts schema_migrations.
- Suggested fix: After writing the restored DB run PRAGMA integrity_check + PRAGMA foreign_key_check and compare schema_migrations/tables/counts with the manifest; fail restore on mismatch.

## Limitations / not claimed

- Synthetic fixture only: no real user data, no live production database, no restore-in-place or rollback was exercised.
- No off-device backup/destination, retention on remote storage, or disaster-recovery drill was tested; the archive stayed in the same temp filesystem.
- Passphrase generation/storage/key recovery is out of scope; the drill generated a random in-memory passphrase and never wrote it anywhere.
- Attachment and other data-directory files are NOT in the archive (see BACKUP-DEF-02); only the SQLite database + manifest are backed up.
- The restored app was exercised through in-process Hono app.request() calls only (health, readiness, projects, prompts, workforce, agent integrations, handoffs, attachment fetch); no browser/UI or background scheduler was started.
- Timings are single-run observations on this machine and are not performance guarantees.
- Application boot after restore adds idempotent seed rows (listed in bootAddedRowCounts); the raw restored DB was verified byte-for-byte against the backup before boot.

- Not claimed: off-device / disaster-recovery readiness
- Not claimed: live production restore or rollback
- Not claimed: restoring attachment bytes or other non-DB files
- Not claimed: passphrase/key recovery
- Not claimed: UI end-to-end or background scheduler behavior after restore
- Not claimed: crash-consistency during a concurrent write (backup was taken with the source closed)

## Reproduce

```bash
node scripts/verify-backup-roundtrip.mjs --out reports/evidence/backup-restore-full-state.json
node --test packages/shall-backup/test/app-state-roundtrip.test.js
node --test packages/shall-backup/test/*.test.js
```

The runner creates a fresh mkdtemp directory, generates a random in-memory passphrase, writes evidence JSON + MD, and deletes all temp state. It never reads or writes the real application data directory.
