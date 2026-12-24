# V10 R02 — W581-F2 independent audit of w684 keyed restore-evidence authenticity

> **Status:** `PASS_WITH_FINDINGS` — the w684 additive keyed HMAC-SHA256
> restore-evidence authenticity layer independently reproduces and meets its
> declared scope. **No product or test defect was found in the audited diff.**
> The findings are Low/Info residual boundaries inherent to a same-passphrase
> symmetric MAC and to intentional historical no-key compatibility; they are
> documented in the subject doc and do not contradict its claims. **W581-F2
> remains OPEN. This is an AI independent audit — NOT R02/C4 acceptance or
> qualification; NOT a release GO.**
>
> **Task:** `R02-W581-F2-AUDIT` · **Worker:** `w686-r02-f2-audit`
> **Subject (read-only):** `ff666e9f0751ae8e5d0b38510f8f4de4cddb97ed` — w684
> `R02 W581-F2: add keyed restore-evidence authenticity`
> **Base:** `6ba089262e8bb3c3205af3728b501619950d9251` · **Branch:**
> `swarm/r02-f2-keyed-audit` · **Worktree:**
> `.worktrees/worker-686-r02-f2-audit` · **As of:** 2026-12-24 (Asia/Dubai) ·
> Node v24.15.0 · macOS arm64
> **Local-first steer:** local-only, no push/PR/merge/fetch/remote/gh writes;
> only `mshall/shall-control-center`; no Kiorly; zero spend; no credentials,
> Keychain/SecureStore, live data/devices, network, deploy or releases;
> synthetic temp SQLite fixtures only; targeted keychain-free tests only;
> no full suite, no browser.

## 1. Verdict and findings

**Verdict: `PASS_WITH_FINDINGS`** for the declared w684 W581-F2 keyed-authenticity
slice. Every required probe passed in a new independent test (`5/5`) and in the
keychain-free R02/backup/restoreDrill regressions. No product change was made by
this audit.

| Issue | Severity | Introduced by w684? | Finding | Recommendation |
|---|---|---|---|---|
| `W686-F2-F1` | **Low** — residual downgrade boundary (documented, w684 §4.4) | No (base had no keyed claim at all) | Keyed enforcement requires a supplied passphrase. With no passphrase, `verifyRestoreRuntimeManifest` on a keyed target returns `ok:true, authenticated:false, authenticity.status:'key-required'`; after an attacker strips the `authenticity` claim and re-hashes the tip, the same call returns `ok:true, authenticated:false, authenticity.status:'legacy-unkeyed'`, and `evaluateServiceRestoreEvidence(...)` without a passphrase returns `verdict:'pass'` with 0 blockers. **`v7RestoreWiring.apply` always supplies the passphrase**, and then all three paths block (`restore_authenticity_unverified`; verifiers throw `ERR_RESTORE_AUTHENTICITY_UNKEYED`). Only a no-key caller that reads only `.ok`/`verdict` accepts the stripped evidence. | Keep requiring a passphrase on new/apply paths and inspect `authenticity.authenticated === true`. W581-F2 stays OPEN until the Lead decides whether no-passphrase legacy evidence may ever be accepted; do not present `.ok:true` alone as authentication. |
| `W686-F2-F2` | **Info** — API semantics / naming | No — intentional history compatibility | `.ok:true` from the two service verifiers still means "the unkeyed consistency checks passed", not "authenticated". All in-repo production callers were updated (adapter adds `runtime_manifest_authenticity_unverified` / `account_evidence_authenticity_unverified` and omits the evidence; the evaluator blocks keyed-without-key; v7 passes the passphrase); a repo-wide search found no other production caller. A downstream consumer that checks only `.ok` can still misread keyed-but-unauthenticated evidence. `authenticated:true` means "the tag matched a key derived from the owner passphrase", not host/OS attestation (see `F3`). | External callers must check `authenticated === true` / `authenticity.status`. Prefer user-facing wording such as "backup-passphrase verified" over "authenticated" where it could be read as host attestation. |
| `W686-F2-F3` | **Info** — symmetric-MAC boundary, confirmed (documented, w684 §4.2/§4.5) | No — inherent design | A backup-passphrase holder can recompute the HMAC tag. The new audit test does exactly that: after a report-only `dataLoss` lie and chain relink, it re-tags the tip with the correct passphrase; `verifyRestoreEvidenceAuthenticity` then returns `keyed-verified` and the evaluator returns `verdict:'pass'` with 0 blockers. There is no OS-held/hardware key, no non-repudiation and no protection from the passphrase holder. w684's doc states this accurately and does not overstate host authentication. | Do not describe this as a signature, hardware attestation or host authentication. If protection from the passphrase holder is required, that is a separate asymmetric/hardware design, not an extension of this layer. |
| `W686-F2-F4` | **Info** — hardening nit, not exploitable without target write access | Yes (new function) | `verifyRestoreEvidenceAuthenticity` validates the chain from one read (`verifyRestoreAuditChain`) and then re-reads receipts/report in `readRestoreEvidenceArtifacts`, comparing only `receipts.length === chain.count`. A concurrent writer could make the returned `receiptTipHash` (first read) differ from the HMAC-verified second-read tip. A forged tag still cannot pass (the key is required), and the attacker already has target write access; the note is about result consistency. | Optional hardening: validate the chain on the same bytes used for the HMAC (or re-check the whole chain on the second read), so chain facts and the HMAC-verified tip are always one snapshot. |
| `W686-F2-F5` | **Info** — password-verifier observation | Yes (inherent to HKDF-from-passphrase) | HKDF-SHA256 is fast and the tag is a public offline passphrase check: anyone holding target evidence can test guesses with native HMAC speed once, instead of the archive's scrypt cost. Evidence/archives are already at-rest local data and `assertBackupKey` enforces a minimum 12-character non-blank passphrase; the archive's scrypt remains the slow path for archive guessing. The w684 claims do not promise online-guess resistance. | Keep the existing strong-passphrase policy; do not treat this tag as password-hardening. A dedicated slow KDF/key-check design is a separate decision. |

No other finding was identified in the audited diff. In particular: the
documented HKDF/HMAC construction, claim coverage, domain separation, salt
freshness, error codes, adapter/evaluator blocking, v7 passphrase threading and
the "no passphrase/key stored or echoed" claims were all reproduced.

## 2. Subject diff reviewed

`git diff --name-status 6ba08926..ff666e9f` = 20 files (+1563/−85):

| Path group | Change |
|---|---|
| `apps/local-runtime/src/isolatedRestoreService.js` | Adds `createHmac`/`hkdfSync`/`randomBytes`/`timingSafeEqual` use; `deriveRestoreEvidenceAuthenticityKey` (L249), `computeRestoreEvidenceAuthenticityTag` (L299), descriptor shape validation (L325); additive claim on the tip receipt during restore (L4502–4520) and the new `verifyRestoreEvidenceAuthenticity` export (L3155, tag compare L3234); optional `passphrase` on `verifyRestoreRuntimeManifest` (L3289) and `verifyRestoreAccountEvidence` (L3576), both calling `verifyRestoreEvidenceAuthenticityForVerifier` (L3255) at the end. New error codes `ERR_RESTORE_AUTHENTICITY_FAILED`, `ERR_RESTORE_AUTHENTICITY_TAMPERED`, `ERR_RESTORE_AUTHENTICITY_UNKEYED`. The original SHA-256 seals are unchanged. |
| `apps/local-runtime/src/restoreEvidenceAdapter.js` | Optional `passphrase` threaded through `verifyServiceRuntimeManifest`, `verifyServiceAccountEvidence`, `mapServiceRestoreToDrillInput` and `evaluateServiceRestoreEvidence`; keyed evidence that fails authentication adds `runtime_manifest_authenticity_unverified` / `account_evidence_authenticity_unverified` and omits the evidence; the evaluator adds `restore_authenticity_unverified` and forces `verdict:'blocked', ok:false` when keyed evidence (or any explicitly supplied passphrase) is not authenticated (L1003–1016). |
| `apps/local-runtime/src/v7RestoreWiring.js` | Passes the in-memory apply `passphrase` to `verifyRestoreRuntimeManifest` (L876), `verifyRestoreAccountEvidence` (L908) and `evaluateServiceRestoreEvidence` (L954–970); adds `authenticated`/`authenticityStatus` to the runtime/account summaries; adds safe messages for the three new codes and maps them to 409. |
| `apps/local-runtime/test/v10-r02-w581-f2-keyed-authenticity.test.js` + `docs/.../v10-r02-w581-f2-keyed-authenticity.md` | w684's new 4-test worker file and handoff doc; read and reproduced (not modified here). |
| 15 existing R02 test files | Updated to supply the backup passphrase to keyed verification and/or assert the unkeyed-consistency-but-keyed-refused split (recovery-proof current/independent, runtime-manifest validation/proof, account-manifest proof, account-security model, authoritative verifier, disposable rehearsal, isolated-restore hardening, durable-jobs hardening, evidence contract, all four W581-F4 files). Reviewed the removed assertions: they were replaced by the keyed expectation, not weakened. |

The w684 doc's claims table (§1–§4) was checked against the code and against the
new independent probes below. The doc explicitly labels the layer a symmetric
MAC, not a signature, and does not claim OS-held keys, non-repudiation or
protection from a passphrase holder.

## 3. Independent verification

New test: `apps/local-runtime/test/v10-r02-w581-f2-keyed-independent-audit.test.js`
(own fixture; does not import or copy state from the w684 test).
Its `ownCanonicalJson` and `independentTag` re-implement the documented
canonicalization, HKDF-SHA256 (`info` = literal
`shall.restore-evidence.authenticity.hmac-sha256.v1`) and HMAC-SHA256 using
only `node:crypto` and the public spec constants; the domain/schema/info values
are literals in the test so a silent product change would break the
recomputation. The fixture is a fresh synthetic temp DB (all migrations, one
account-security ledger, profile files), real encrypted backup, real isolated
restore, real adapter/evaluator. Every HMAC recomputation is byte-compared to
the stored 64-hex tag.

| Check | Result |
|---|---|
| Independent recompute of the stored tag from passphrase + salt + fixed info + documented claims | **PASS** — byte-for-byte equal. The claim object contains the unsigned tip receipt (every field except `receiptHash`/`authenticity`), `previousReceiptHash` (= receipt 1 `receiptHash`), `archiveSha256` (= verified archive sha), `backupId` (= verified backupId), `reportSha256` (= `sha256(report bytes)`), `runtimeManifestDigest` (= receipt mirror = `report.runtimeManifest.seal.digest`) and `accountEvidenceSha256` (= `sha256(canonicalJson(report.accountEvidence))`). |
| Claim sensitivity | **PASS** — changing each of archive sha256, backupId, previousHash, runtime manifest digest mirror, tip `dataLoss`, adding an unsigned tip field, deleting a tip field, changing the accountEvidence object, or appending one byte to the report each changes the independently computed tag. |
| Fresh 32-byte salt per restore | **PASS** — three restores from the same archive + same passphrase into three targets have three distinct 64-hex salts and three distinct tags; each target's tag independently recomputes. Salt/tag are public descriptor fields only. |
| Domain separation | **PASS** — same passphrase + same salt under another HKDF info/claims info produces a different tag; a raw-passphrase-keyed HMAC over the same claims differs from the stored tag (HKDF subkey is actually used); a tampered descriptor `info` is rejected `ERR_RESTORE_AUTHENTICITY_TAMPERED` structurally; an extra descriptor key is rejected `TAMPERED`; swapping only the salt breaks the tag `AUTHENTICITY_FAILED`. |
| Missing passphrase | **PASS (as designed)** — `verifyRestoreEvidenceAuthenticity` without a passphrase or with `null` returns `{ok:false, keyed:true, authenticated:false, status:'key-required'}` (never throws); `verifyRestoreRuntimeManifest` without/`null` returns `ok:true, authenticated:false, authenticity.status:'key-required'`; `evaluateServiceRestoreEvidence` on keyed evidence without a key is `blocked` + `restore_authenticity_unverified`. See `F1`/`F2` for the compatibility caveat. |
| Wrong passphrase / normalization | **PASS** — wrong passphrase, whitespace-only, passphrase+extra and uppercased passphrase all throw `ERR_RESTORE_AUTHENTICITY_FAILED`; `''`, `123`, `true`, `{}`, `[]`, a `Buffer` of the passphrase and a `new String(passphrase)` all throw `ERR_RESTORE_INVALID_INPUT` from all three verifiers. The evaluator is `blocked` with `authenticated:false` for `''`, `123` and `null`. The adapter with `''` yields `ok:false` + `runtime_manifest_authoritative_verification_failed` + `runtime:null`; with no passphrase it yields `ok:false` + `runtime_manifest_authenticity_unverified` + `runtime:null`, and with the correct passphrase `ok:true` + `keyed-verified`. `verifyServiceAccountEvidence` likewise returns `account_evidence_authenticity_unverified` (source/target account `null`) without a key and `keyed-verified` with it. |
| Report-only `dataLoss` rewrite + relink | **PASS** — set `dataComparison.dataLoss.unintendedRows=7`, `rows=intentionalRows+7`, rewrite report bytes and relink tip artifact sha/bytes + `receiptHash`: the unkeyed chain is consistent and the unkeyed runtime verifier returns `ok:true, authenticated:false, key-required`; the keyed authenticity/runtime/account verifiers throw `ERR_RESTORE_AUTHENTICITY_FAILED`; the evaluator is `blocked` with `restore_authenticity_unverified` both with and without a key; the restored DB still holds the original project name (no DB change). |
| Fully consistent rewrite (DB + manifest facts + reseal + report + receipt hash + digest mirror) | **PASS** — after updating the DB row, recomputing the table summary, resealing `runtimeManifest`, updating `runtimeSnapshot.sealDigest`, the tip `runtime.manifestSealDigest` mirror, report artifact and `receiptHash`: the unkeyed chain/runtime/account consistency checks all return `ok:true` (unauthenticated, `key-required`), but keyed runtime and account verification throw `ERR_RESTORE_AUTHENTICITY_FAILED`; the evaluator with the key is `blocked` with `restore_authenticity_unverified` **and** `data_row_hash_mismatch` (the independent source baseline still sees the rewritten row); without a key it is also `blocked`. |
| Receipt-1 / archive / extra-field / replay variants | **PASS** — all with a consistent unkeyed chain: modifying receipt-1 `manifestSummary` + relinking receipt-2 `previousHash` → `AUTHENTICITY_FAILED`; modifying tip `archive.sha256` + `backupId` → `AUTHENTICITY_FAILED`; adding an unsigned tip field → `AUTHENTICITY_FAILED`; descriptor `info` domain → `TAMPERED`; extra descriptor key → `TAMPERED`; copying another restore target's whole `authenticity` block (different salt/tag) → `AUTHENTICITY_FAILED`; swapping only its salt → `AUTHENTICITY_FAILED`. |
| Stripped claim → legacy-unkeyed | **PASS** — delete `authenticity`, re-hash tip: raw authenticity API returns `{ok:false, keyed:false, authenticated:false, status:'legacy-unkeyed'}` (with or without a passphrase); `verifyRestoreRuntimeManifest` without a passphrase returns `ok:true, authenticated:false, legacy-unkeyed`; with a passphrase the runtime/account verifiers throw `ERR_RESTORE_AUTHENTICITY_UNKEYED`; the evaluator with a passphrase is `blocked` + `restore_authenticity_unverified`; without a passphrase it returns `verdict:'pass'` while explicitly labelling `legacy-unkeyed, authenticated:false` — the documented `F1` residual boundary. |
| No passphrase / derived key / tag echo | **PASS** — report+receipt bytes, `restored` result, evaluator result, and the successful authenticity result contain neither the passphrase nor the derived HKDF key (hex or base64) nor a `passphrase` field; error message + JSON + stack for wrong passphrases contain neither the correct nor the wrong passphrase, nor the derived key, nor the tag. The public salt/tag appear only in the intentional descriptor and the authenticity result. `timingSafeEqual(suppliedTag, expectedTag)` is present after the hex/length checks; derived key buffers are zero-filled in `finally`. |
| v7 apply passphrase threading | **PASS (static + regression)** — source passes `passphrase` to `verifyRestoreRuntimeManifest`, `verifyRestoreAccountEvidence` and `evaluateServiceRestoreEvidence`; the three new error codes have safe messages and 409 mapping. The existing `v10-r02-isolated-restore-wiring` and neighbouring v7 suite pass in the R02 matrix below. |
| Symmetric-MAC boundary | **PASS (limitation confirmed, `F3`)** — after the report-only `dataLoss` lie, a passphrase holder recomputes/replaces the tag and re-hashes the tip: `verifyRestoreEvidenceAuthenticity` → `keyed-verified, authenticated:true`; runtime verifier authenticated; evaluator with the passphrase → `verdict:'pass'`, 0 blockers. Documented in w684 §4.2/§4.5; no overstatement of host authentication found. |
| Old callers / tests | **PASS** — repo-wide production callers of the two verifiers are only the adapter and v7 wiring (both updated to pass the passphrase/require authentication); the 15 updated existing tests assert the new keyed split rather than removing coverage; the full keychain-free R02 matrix passes below. |

## 4. Commands and results

All commands ran in the assigned worktree (`apps/local-runtime` unless noted),
keychain-free, synthetic temp fixtures only. Node v24.15.0.

| Command | Result |
|---|---|
| `node --test test/v10-r02-w581-f2-keyed-independent-audit.test.js` | **5 tests · 5 pass · 0 fail** (≈3.5 s) — the new independent audit file |
| `node --test $(ls test/v10-r02-*.test.js \| grep -v -E 'account-security-browser-e2e\|account-security-runtime-ui-validation\|account-terminal-rtl-validation')` | **32 files · 164 tests · 161 pass · 3 skipped (opt-in env-gated) · 0 fail** (≈13.4 s) — includes w684's 4-test file, the 5-test independent audit and the updated existing R02 files |
| `SHALL_V10_R02_BACKUP_DRILL=1 SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1 SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION=1 node --test test/v10-r02-backup-restore-runtime.test.js test/v10-r02-restore-drill-real-receipts.test.js test/v10-r02-runtime-manifest-validation.test.js` (with `*_EVIDENCE` paths redirected to temp) | **3 tests · 3 pass · 0 fail** — the three env-gated opt-in tests that skip in the matrix |
| `node --test packages/shall-backup/test/*.test.js` (repo root) | **65 tests · 65 pass · 0 fail** |
| `node --test packages/shall-product/test/restoreDrill.test.js` (repo root) | **42 tests · 42 pass · 0 fail** |
| `node scripts/secret-scan.mjs` (repo root, after staging the new files) | **passed — 2412 tracked text files, 0 findings** |
| `git diff --cached --check` | clean |

The three opt-in files' evidence paths were redirected to temp; the
restore-drill-real-receipts test's own path guard created its evidence under
`apps/local-runtime/tmp/` during the run, and that untracked directory was
removed before commit. No full `npm test`, browser, live device, network,
Keychain or deploy was run. No file outside this worktree was used.

## 5. Files added by this audit

| Path | Purpose |
|---|---|
| `apps/local-runtime/test/v10-r02-w581-f2-keyed-independent-audit.test.js` | New independent 5-test audit fixture (own fixtures; no product/existing-test edit). |
| `docs/implementation/workstreams/v10-r02-w581-f2-keyed-independent-audit.md` | This verdict/evidence record. |
| `reports/evidence/v10-r02-w581-f2-keyed-independent-audit-2026-12-24.json` | Machine-readable evidence summary (verdict, subject/base SHAs, checks, results, findings). |

No product source, existing test, existing doc, ledger, checkpoint, UX/help or
pin was edited. No push, PR, merge, fetch, remote, gh, network, deploy or spend
occurred. No R02/C4 acceptance or GO is claimed.

## 6. Recorded limits and next steps

- **W581-F2 remains OPEN.** This audit reproduces and scopes the w684 keyed
  layer; the Lead decides acceptance. It is a symmetric MAC keyed from the
  owner backup passphrase; there is no OS/hardware-held key, no host
  attestation, no non-repudiation and no protection from a passphrase holder
  (`F3`, confirmed by test 5).
- **Legacy/no-key downgrade (`F1`).** A no-passphrase caller reading only
  `.ok`/`verdict` accepts keyed evidence without authentication and accepts a
  stripped legacy claim as historical legacy-unkeyed. The v7 apply path always
  supplies the passphrase and blocks; W581-F2 should not close while a
  no-passphrase path may still be treated as a pass by any consumer.
- **`F2` naming/API caveat.** `.ok:true` is not authentication; only
  `authenticated === true` / `authenticity.status === 'keyed-verified'` is.
- **Optional hardening (`F4`).** Re-read/validate the chain on the same bytes
  as the HMAC to remove the theoretical concurrent-writer consistency window.
- No product, test or evidence defect was found in the w684 diff; the
  previously updated recovery-proof expectations (formerly "fully consistent
  rewrite accepted") now assert the keyed refusal and the unkeyed-consistent
  split, which the independent probes reproduce.
- No RTO/RPO, account-evidence quality, hardening coverage, concurrency,
  rollback, W581-F4 or other W581 slices were re-audited here.
