# V10 R02 — W581-F2 strict-authenticity independent audit (w690)

> **Status:** `PASS_WITH_FINDINGS` — the w687 strict no-key/legacy authenticity
> fix meets the declared boundary in an independent fixture and in the focused
> R02/backup/restoreDrill regressions. No new product or test weakening defect
> was found in the audited diff. The findings are the known symmetric-MAC and
> no-key legacy/stripping boundaries (Low/Info, not regressions of w687).
> **W581-F2 remains OPEN. This is an independent AI audit, NOT R02/C4
> acceptance, qualification, or a release GO.**
>
> **Task:** `R02-W581-F2-STRICT-AUDIT` · **Worker:**
> `w690-r02-f2-strict-audit` · **Subject:** `58cc08f396b1979243c7d31b958fe782b077562b`
> (w687 `fix(v10): fail closed restore authenticity without key`) · **Base:**
> `60a1a219e1ec4682e54cad1d992719946aab1aed` · **Branch:**
> `swarm/r02-f2-strict-audit` · **Worktree:**
> `.worktrees/worker-690-r02-f2-strict-audit` · **As of:** 2026-12-24
> (Asia/Dubai) · Node v24.15.0 · macOS arm64
> **Local-first:** local-only; no push/PR/merge/fetch/remote/gh, no Kiorly, no
> spend, no credentials/Keychain/live data/network/deploy/browser/full suite;
> synthetic temp fixtures only; targeted keychain-free tests only.

## 1. Verdict and findings

**Verdict: `PASS_WITH_FINDINGS`** for the w687 strict boundary.

| ID | Severity | Introduced by w687? | Finding / disposition |
|---|---|---|---|
| `W690-F2-A-1` | **Low** — residual boundary (documented, not a regression) | No (symmetric MAC from w684) | **Symmetric MAC re-tag.** A backup-passphrase holder can recompute the HKDF/HMAC tag after a report-only `dataLoss` lie and re-hash the tip; `verifyRestoreEvidenceAuthenticity` then returns `keyed-verified` and the evaluator returns `pass` with 0 blockers (reproduced in audit test 3). This is not a host-held signature and gives no protection from a passphrase holder. It is an inherent design boundary, already documented by w684/w687; it does not contradict the w687 strict-gate claims. |
| `W690-F2-A-2` | **Low** — residual visibility boundary (fail-closed) | No (historical legacy evidence) | **No-key legacy/stripping indistinguishability.** A stripped keyed claim (re-hashed) is `legacy-unkeyed`, the same status as genuine historical legacy evidence, to a no-key verifier. w687 now blocks both: raw `ok:false, consistencyOk:true`, adapters omit evidence, evaluator is `blocked` with exactly one `restore_authenticity_unverified` blocker and never `pass`/0 blockers. The boundary is therefore visibility/compatibility only and cannot silently accept; it still means legacy acceptance requires a key supplied out of band and is not distinguishable from stripping without one. |
| `W690-F2-A-3` | **Info** — verification needs the passphrase in memory | No | No key is persisted; v7 apply reuses the owner-supplied apply passphrase for all three key-aware calls (`v7RestoreWiring.js:876`, `:908`, `:954-967`). A later unattended verification without re-entering the passphrase is not possible (no stored key, intentionally). |
| `W690-F2-A-4` | **Info** — static/source coupling | No | The adapters check `authenticity.authenticated !== true` rather than also checking `authoritative.ok`; today both verifiers define `ok` exactly as `authenticated === true`, so the checks are equivalent. The strict regression tests pin both fields to the same value. Not a defect. |

No blocking defect (no path that yields a pass with unauthenticated metadata) was
found. In particular: raw no-key `ok:false`, adapter omission, evaluator
unconditional gate, supplied-key ladder, wrong key, relinked report-only tamper,
fully consistent rewrite, stripped-claim refusal, v7 apply passphrase threading
and no-secret-echo all passed.

## 2. Subject diff reviewed

`git diff --name-status 60a1a219..58cc08f3` — 25 files, +843/−128:

| Group | Change |
|---|---|
| `apps/local-runtime/src/isolatedRestoreService.js` | `verifyRestoreRuntimeManifest` (`ok: authenticity.authenticated === true`, `consistencyOk:true`) at L3533-3535; `verifyRestoreAccountEvidence` same at L3695-3697; JSDoc only around `verifyRestoreEvidenceAuthenticityForVerifier`. The `verifyRestoreEvidenceAuthenticity` function body itself is **unchanged**. |
| `apps/local-runtime/src/restoreEvidenceAdapter.js` | `verifyServiceRuntimeManifest` rejects any `authenticity.authenticated !== true` (`runtime_manifest_authenticity_unverified`, L496-498); `verifyServiceAccountEvidence` rejects any `verified.authenticity.authenticated !== true` (`account_evidence_authenticity_unverified`, returns `authenticity`, L1399-1407); `evaluateServiceRestoreEvidence` always requires `authenticity.authenticated === true` (L1012-1028). The old `requiresVerification = authenticity.keyed === true \|\| passphraseSupplied` gate is gone from source. |
| 20 existing R02 test files (under `apps/local-runtime/test`) | Reviewed line-by-line: 114 assertion lines added vs 91 removed, no `test(...)` removed. 16 files only add `passphrase: PASSPHRASE` to calls/assertions that assert acceptance (all added non-blank lines in those files contain that key). The four larger diffs (`w581-f2-keyed-authenticity`, `w581-f2-keyed-independent-audit`, `recovery-proof-current`, `recovery-proof-independent-audit`) replace former `ok:true`/`verdict:'pass'` expectations for unauthenticated metadata with stricter `ok:false` + `consistencyOk:true` + explicit `key-required`/`legacy-unkeyed` + blocked-expectation assertions and add keyed-pass checks. No security or blocker assertion was removed or loosened. |
| New w687 test `v10-r02-w581-f2-strict-auth.test.js`, new doc and pointer doc | Read as claims under test, not modified. |

`v7RestoreWiring.js` is unchanged in this diff; inspected and exercised
behaviourally (see test 1) — it supplies the in-memory passphrase to
`verifyRestoreRuntimeManifest`, `verifyRestoreAccountEvidence`, and
`evaluateServiceRestoreEvidence` (L876, L908, L954-967).

`verifyRestoreEvidenceAuthenticity` body equality (own extraction from both
revisions):

- base `60a1a219`: SHA-256 `512b6917ae304f5ae7720cf44dc658a78e88449b319780d3bef669f5f076a75e` (3408 chars)
- head `58cc08f3`: same SHA-256 (identical = true)

## 3. Independent audit test and checks

New test: `apps/local-runtime/test/v10-r02-w581-f2-strict-independent-audit.test.js`
(**4/4 tests, 4 pass, 0 fail**). It builds its own synthetic temp fixture: own
SQLite seed rows (`t_w690_f2`, `u_w690_f2`, `acc_w690_f2_audit`, project
`W690_F2_STRICT_AUDIT_SENTINEL_PROJECT`), own timestamps, own profile files,
real encrypted backup and real isolated restore. Its `ownCanonicalJson`,
`receiptHash`, HKDF/HMAC recomputation and DB summary are independent
re-implementations from the documented contract (not copies of worker test
helpers). It imports only production APIs and public constants.

| Check | Result |
|---|---|
| Keyed, no key: raw authenticity / runtime / account | **PASS** — `verifyRestoreEvidenceAuthenticity` = `ok:false, keyed:true, authenticated:false, status:'key-required'`; with `passphrase:null` the same; `verifyRestoreRuntimeManifest` and `verifyRestoreAccountEvidence` = `ok:false, consistencyOk:true, authenticated:false, authenticity.ok:false, authenticity.status:'key-required'`. |
| Keyed, correct key: raw | **PASS** — raw + runtime + account `ok:true, authenticated:true, authenticity.status:'keyed-verified'` (raw authenticity `keyed:true`). |
| Keyed, no key: adapters | **PASS** — `verifyServiceRuntimeManifest` `ok:false`, `runtime_manifest_authenticity_unverified` exactly once, `runtime:null`, authenticity `key-required`; `verifyServiceAccountEvidence` `ok:false`, `account_evidence_authenticity_unverified` exactly once, `sourceAccount/targetAccount/accountId:null`, authenticity `key-required`. |
| Keyed, correct key: adapters | **PASS** — runtime `ok:true`, `problems:[]`, runtime evidence present; account `ok:true`, `problems:[]`, `accountId` correct, both accounts present; both authenticity `keyed-verified`. |
| Evaluator, no key (omitted and `null`) | **PASS** — `verdict:'blocked', ok:false`, exactly one `restore_authenticity_unverified` blocker with `authenticityStatus:'key-required'`, `diff.identical:false`, no pass; **never 0-blocker/pass**. |
| Evaluator, correct key | **PASS** — `verdict:'pass', ok:true, blockers:[]`, `diff.identical:true`, authenticity `keyed-verified`, `authenticated:true`. |
| No passphrase / derived key stored or echoed | **PASS** — report+receipt text, every file in the keyed target tree, every result object (including failure results) checked for the synthetic passphrase and the HKDF key (hex/base64); a `passphrase` shape is absent. No derived key/passphrase returned. |
| v7 apply key threading (behavioural) | **PASS** — real `createV7RestoreCoordinator(...).preview(...)` + `.apply({confirm:true, previewDigest})` on a fresh target: `verdict:'pass', ok:true, blockers.length:0`; `runtimeManifest.authenticated:true, authenticityStatus:'keyed-verified'`; `accountEvidence.status:'verified', authenticated:true, authenticityStatus:'keyed-verified'`; result has no passphrase/derived-key echo; v7 target tree contains none. Because the evaluator always requires authentication, this pass demonstrates the test passphrase reached all three calls. |
| Stripped keyed claim (delete tip `authenticity`, re-hash `receiptHash`; chain `ok:true`) — raw | **PASS** — `verifyRestoreEvidenceAuthenticity` (`{}` and supplied key) `ok:false, keyed:false, authenticated:false, status:'legacy-unkeyed'`; runtime/account no-key `ok:false, consistencyOk:true, authenticated:false, authenticity.status:'legacy-unkeyed'`; with key both throw `ERR_RESTORE_AUTHENTICITY_UNKEYED` (no passphrase echo). |
| Stripped claim — adapters | **PASS** — no key: runtime/account `ok:false` with their `*_authenticity_unverified` problem exactly once, evidence `null`, authenticity `legacy-unkeyed`. With key: runtime `ok:false` + `runtime_manifest_authoritative_verification_failed`; account `ok:false` + `errorCode:ERR_RESTORE_AUTHENTICITY_UNKEYED` + account values `null`. |
| Stripped claim — evaluator (no key and supplied key) | **PASS** — both `verdict:'blocked', ok:false`, `blockers.length > 0`, **exactly one** `restore_authenticity_unverified` blocker with `authenticityStatus:'legacy-unkeyed'`, `report.authenticity.status:'legacy-unkeyed', authenticated:false`, `diff.identical:false`; never `pass` or 0 blockers. |
| Old evaluator gate removed | **PASS** — source contains no `requiresVerification`; static guard confirms `if (authenticity.authenticated !== true)` is present. |
| Wrong key (clean keyed target) | **PASS** — raw authenticity/runtime/account throw `ERR_RESTORE_AUTHENTICITY_FAILED`; error message/JSON/stack contain neither the wrong/correct passphrase nor derived key/tag. Runtime adapter `ok:false` (`runtime_manifest_authoritative_verification_failed`, runtime null); account adapter `ok:false` (`errorCode:ERR_RESTORE_AUTHENTICITY_FAILED`, accounts null); evaluator `blocked`, exactly one auth blocker with `authenticityStatus:'failed'`, `authenticity.errorCode:ERR_RESTORE_AUTHENTICITY_FAILED`; result has no key/tag echo. |
| Relinked report-only `dataLoss` lie (`unintendedRows: 11`, report re-written, artifact sha/bytes + tip receiptHash relinked; chain `ok:true`) | **PASS (refused)** — no-key runtime/account `ok:false, consistencyOk:true, authenticated:false, key-required`; keyed authenticity/runtime/account throw `ERR_RESTORE_AUTHENTICITY_FAILED`; evaluator no-key blocked + `key-required`, evaluator keyed blocked with `authenticity.status:'failed'` / `errorCode:ERR_RESTORE_AUTHENTICITY_FAILED`, exactly one auth blocker. |
| Fully consistent rewrite (DB row + recomputed summary + manifest facts + reseal + report bytes + tip receiptHash + digest mirror; chain `ok:true`) | **PASS (refused)** — no-key runtime/account `ok:false, consistencyOk:true, key-required`; keyed runtime/account throw `ERR_RESTORE_AUTHENTICITY_FAILED`; no-key evaluator blocked; keyed evaluator blocked with one auth blocker + `data_row_hash_mismatch` (independent source baseline sees the rewritten row); the rewritten DB value is actually present. |
| Symmetric-MAC boundary (report-only lie + independent tag recomputation by the passphrase holder) | **PASS (limitation reproduced, `W690-F2-A-1`)** — `verifyRestoreEvidenceAuthenticity` `keyed-verified`, evaluator `pass` with 0 blockers; no-key evaluator remains blocked with one auth blocker. Not a new w687 issue; the w687 claims do not promise host-held authentication. |
| Existing 20 updated tests | **PASS (read review)** — only acceptance calls now supply the correct backup passphrase, or unauthenticated expectations were made stricter (`ok:false`/`blocked` + consistency + status); no removed test or loosened assertion. Details in §2. |
| Source guards | **PASS** — two raw `ok: authenticity.authenticated === true` returns; old keyed-only adapter guards gone; evaluator unconditional gate; v7 wiring passes passphrase to all three calls. |

## 4. Commands and results

All commands ran in this audit worktree; Node v24.15.0; synthetic temp fixtures
only; no `npm test` full suite, browser, Keychain, live data, network or deploy.

| Command | Result |
|---|---|
| `node --test test/v10-r02-w581-f2-strict-independent-audit.test.js` | **4 tests · 4 pass · 0 fail** (≈7.3 s) — new independent audit |
| `node --test $(ls test/v10-r02-*.test.js \| grep -v -E 'account-security-browser-e2e\|account-security-runtime-ui-validation\|account-terminal-rtl-validation')` (in `apps/local-runtime`) | **34 files · 170 tests · 167 pass · 3 skipped (opt-in) · 0 fail** (≈39.6 s) |
| Opt-in 3 files with `SHALL_V10_R02_BACKUP_DRILL=1`, `SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1`, `SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION=1` and evidence paths in `apps/local-runtime/tmp/w690-audit-evidence` | **3 tests · 3 pass · 0 fail**; temp evidence dir removed before commit |
| `node --test packages/shall-backup/test/*.test.js` | **65 tests · 65 pass · 0 fail** |
| `node --test packages/shall-product/test/restoreDrill.test.js` | **42 tests · 42 pass · 0 fail** |
| `node scripts/secret-scan.mjs` (after staging the three new audit files) | **passed — 2421 tracked text files, 0 findings** |
| `git diff --cached --check` / `git diff 60a1a219..HEAD --check` | **clean** |
| `git diff --name-status 60a1a219..58cc08f3` + line diff review of 20 updated tests | **reviewed** (see §2) |

The three opt-in tests wrote only `apps/local-runtime/tmp/w690-audit-evidence/`
inside this worktree (untracked); it was removed. No full-suite/browser test was
run.

## 5. Files added by this audit (only)

| Path | Purpose |
|---|---|
| `apps/local-runtime/test/v10-r02-w581-f2-strict-independent-audit.test.js` | Independent 4-test audit fixture (own fixture + own canonical/HMAC recomputation). |
| `docs/implementation/workstreams/v10-r02-w581-f2-strict-independent-audit.md` | This verdict, findings and evidence record. |
| `reports/evidence/v10-r02-w581-f2-strict-independent-audit-2026-12-24.json` | Machine-readable evidence summary. |

No product source, existing test, existing doc, ledger, checkpoint, UX/help or
pin was edited. Nothing was pushed, fetched, merged or deployed.

## 6. Limits and next steps

- **W581-F2 remains OPEN.** The w687 strict gate is effective and consistent
  with its own doc; the Lead decides acceptance. This audit is not R02/C4
  acceptance or a GO.
- Residual **Low**: symmetric MAC (passphrase holder can re-tag a report-only
  lie; no OS/hardware key or non-repudiation) and no-key legacy/stripping
  indistinguishability (now visibility-only: blocked everywhere without a
  key). If those boundaries must close, that is a separate design decision
  (asymmetric/hardware key and/or authenticated legacy provenance), not a
  w687 regression.
- **Info:** verification needs the passphrase in memory (no stored key);
  v7 apply threads the owner-supplied passphrase correctly.
- Recommended next action: Lead review of the diff and this independent
  fixture; keep the strict no-key/legacy block in place; do not report W581-F2
  or R02/C4 closed from this worker result alone.
