# V10 R02 — W581-F2 keyed restore-evidence authenticity (additive HMAC layer)

> **Status:** `BUILT` + targeted `VERIFIED_TEST` (local-only, keychain-free,
> synthetic temp fixtures). **W581-F2 remains OPEN pending independent audit**;
> this advances the boundary, it does not close it. No R02/C4 qualification,
> acceptance, release GO, push, PR, merge, fetch or deploy.

**Task:** `R02-W581-F2-KEYED-AUTH` · **Worker:** `w684-r02-f2-keyed`
**Branch:** `swarm/r02-f2-keyed` · **Worktree:**
`.worktrees/worker-684-r02-f2-keyed` · **Base (unchanged):**
`6ba089262e8bb3c3205af3728b501619950d9251` · **As of:** 2026-12-24 (Asia/Dubai)
**Scope guard:** local-only; no push/PR/merge/fetch/remote/gh; no new
credential/Keychain/SecureStore/live data/device/network/deploy/spend; no full
suite/browser. Ledger, CP, R01, UX/help and pins were not edited.

## 1. What changed

The existing unkeyed SHA-256 seals (`runtimeManifest.seal`, receipt
`receiptHash`, report artifact SHA-256, account-manifest v2 `seal`) are kept
unchanged for consistency and historical compatibility. An **additive keyed
HMAC-SHA256 authenticity claim** now sits on the final (tip) receipt:

```
receipts[1].authenticity = {
  schema: 'shall.isolated-full-restore.authenticity.v1', version: 1,
  algorithm: 'hmac-sha256', kdf: 'hkdf-sha256',
  info: 'shall.restore-evidence.authenticity.hmac-sha256.v1',
  canonicalization: 'canonicalJson',
  salt: <32 random bytes hex, fresh per restore>,
  tag:  <HMAC-SHA256 hex>
}
```

- **Key derivation:** `HKDF-SHA256(passphrase, fresh 32-byte random salt,
  fixed info label) -> 32-byte subkey`. The passphrase is the SAME
  owner-supplied backup passphrase used by the encrypted archive. No new
  credential, Keychain, OS keystore or asymmetric key. Domain separation uses
  the fixed `info` label, `domain` field and per-restore random salt.
- **HMAC claims (`canonicalJson`, built identically at sign and verify):**
  the entire unsigned tip receipt except `receiptHash`/`authenticity`
  (includes `dataLoss`, `runtime.manifestSealDigest`, schema/profile mirror
  facts), `previousHash` (binds receipt 1 / the backup-verified epoch),
  `archiveSha256`, `backupId`, the exact `reportSha256` of the report bytes
  (hence `runtimeManifest`, all report facts including
  `dataComparison.dataLoss`, `accountEvidence`), `runtimeManifestDigest` and
  `accountEvidenceSha256` (`null` when unavailable).
- **Receipt tip:** the tag is inside receipt 2; `receiptHash` is computed over
  the receipt including the tag. Any change to the tip fields, the tag, the
  report bytes, the manifest digest mirror or receipt 1 invalidates either the
  tag or the chain. `verifyRestoreRuntimeManifest`/`verifyRestoreAccountEvidence`
  recompute/re-derive facts first and then verify the tag with
  `timingSafeEqual`.
- **Not stored:** no passphrase, derived key, key-check value or key material is
  written to the report, receipts, archive or returned results; only public
  descriptor fields (scheme/info/salt/tag). Error messages never echo either
  passphrase.

### Verification API semantics

| API / state | Result |
|---|---|
| `verifyRestoreEvidenceAuthenticity({ targetDir, passphrase })` (new export) | `{ ok:true, authenticated:true, keyed:true, status:'keyed-verified', receiptEpoch:2, receiptTipHash, reportSha256, ... }` |
| `verifyRestoreRuntimeManifest({ targetDir, passphrase })` / `verifyRestoreAccountEvidence({ targetDir, passphrase })` | keyed evidence + correct passphrase -> `ok:true, authenticated:true, authenticity.status:'keyed-verified'`; wrong passphrase or tamper -> throws `ERR_RESTORE_AUTHENTICITY_FAILED`; malformed/moved claim or receipt mirror mismatch -> `ERR_RESTORE_AUTHENTICITY_TAMPERED`; legacy evidence + passphrase -> `ERR_RESTORE_AUTHENTICITY_UNKEYED` |
| same verifiers **without** passphrase | keep the unkeyed consistency `ok:true` for historical callers, but expose `authenticated:false` and `authenticity.status:'key-required'` (keyed) or `'legacy-unkeyed'` (no keyed claim). No authentication is claimed. |
| `verifyServiceRuntimeManifest` / `verifyServiceAccountEvidence` (adapter) | accept optional `passphrase`; keyed evidence not authenticated (no key or failure) adds `runtime_manifest_authenticity_unverified` / `account_evidence_authenticity_unverified` and omits the runtime/account evidence (fail closed) |
| `evaluateServiceRestoreEvidence({..., passphrase })` | keyed evidence requires successful HMAC verification: without a passphrase or with a wrong key/tamper the verdict is `blocked` with `restore_authenticity_unverified`; one passphrase already in memory during apply is reused (nothing persisted). A legacy unkeyed report without a supplied passphrase keeps the historical consistency-only result but reports `authenticity.status:'legacy-unkeyed'`, `authenticated:false` and blocks when a passphrase was supplied. |

The v7 restore wiring (`v7RestoreWiring.js`) passes the in-memory apply
passphrase to the manifest verifier, account-evidence verifier and
`evaluateServiceRestoreEvidence`, and adds `authenticated`/`authenticityStatus`
to its runtime/account summaries. The unkeyed `ok:true` is never presented as
authenticated evidence; the new error codes are mapped to safe 409 messages.

## 2. Files changed

Product source (3):

| Path | Change |
|---|---|
| `apps/local-runtime/src/isolatedRestoreService.js` | additive HKDF/HMAC authenticity build + verify; optional `passphrase` on both authoritative verifiers; keyed self-check before restore success; new error codes/constants |
| `apps/local-runtime/src/restoreEvidenceAdapter.js` | optional passphrase threading; keyed-unverified has adapter problems; evaluator blocks keyed-unverified evidence with `restore_authenticity_unverified` and exposes `authenticity` |
| `apps/local-runtime/src/v7RestoreWiring.js` | pass in-memory passphrase to verify/evaluate on apply; safe messages/status for new codes; authenticity summary fields |

Tests updated to pass the backup passphrase to keyed verification and to assert
the new keyed refusal/legacy semantics (15 existing files):
`v10-r02-account-manifest-proof`, `v10-r02-account-security-model`,
`v10-r02-authoritative-restore-verifier`, `v10-r02-disposable-restore-rehearsal`,
`v10-r02-isolated-restore-hardening`, `v10-r02-recovery-proof-current`,
`v10-r02-recovery-proof-independent-audit`,
`v10-r02-restore-durable-jobs-hardening`, `v10-r02-restore-evidence-contract`,
`v10-r02-runtime-manifest-proof`, `v10-r02-runtime-manifest-validation`,
`v10-r02-w581-f4-independent-audit`, `v10-r02-w581-f4-preview-hardening`,
`v10-r02-w581-f4-remain-independent-audit`,
`v10-r02-w581-f4-remaining-hardening`.

**New focused test:** `apps/local-runtime/test/v10-r02-w581-f2-keyed-authenticity.test.js`
— 4 tests:

1. Correct passphrase verifies manifest + account evidence (`keyed-verified`),
   wrong key -> `ERR_RESTORE_AUTHENTICITY_FAILED`, no key -> explicit
   `key-required`/adapter refusal; no passphrase or derived-key material in
   evidence; fresh salt/tag per restore; verification side-effect free.
2. Re-linked report-only `dataComparison.dataLoss` rewrite (no DB change)
   passes only the unkeyed consistency check; keyed HMAC refuses it, evaluator
   blocks it, and even with no passphrase the keyed evidence blocks. Legacy
   unkeyed evidence (claim stripped) is explicit `legacy-unkeyed` /
   `authenticated:false`; passphrase-supplied legacy verification fails
   (`ERR_RESTORE_AUTHENTICITY_UNKEYED`) and evaluation blocks. A stripped
   downgrade after the lie is likewise refused with a passphrase.
3. Fully consistent rewrite (DB value + manifest facts + SHA-256 seal + report
   + receipt hash + manifestSealDigest mirror) passes the unkeyed chain but
   fails the keyed HMAC and blocks the evaluator (`restore_authenticity_unverified`
   + `data_row_hash_mismatch`).
4. Tip-receipt field/tag/mirror tamper, wrong-receipt claim, and authenticity
   replayed from another restore target all fail; duplicate restore still
   `TARGET_EXISTS` with target byte-identical; fresh salt per target.

Existing recovery-proof tests were updated to the keyed reality: the
previously accepted fully consistent rewrite / report-only dataLoss rewrite
now asserts the unkeyed-consistency-but-keyed-refused split (with passphrase
`ERR_RESTORE_AUTHENTICITY_FAILED`, evaluator blocked).

## 3. Verification (targeted, keychain-free, local)

All commands from `apps/local-runtime` unless noted; synthetic temp dirs only.

| Command | Tests | Pass | Fail | Skipped |
|---|---:|---:|---:|---:|
| `node --test test/v10-r02-w581-f2-keyed-authenticity.test.js` | 4 | 4 | 0 | 0 |
| `node --test $(ls test/v10-r02-*.test.js \| grep -v -E 'account-security-browser-e2e\|account-security-runtime-ui-validation\|account-terminal-rtl-validation')` | 159 | 156 | 0 | 3 (the env-gated opt-ins) |
| the 3 opt-in files with `SHALL_V10_R02_BACKUP_DRILL=1`, `SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1`, `SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION=1` and `*_EVIDENCE` paths redirected to a temp dir outside the repo | 3 | 3 | 0 | 0 |
| `node --test packages/shall-backup/test/*.test.js` (repo root) | 65 | 65 | 0 | 0 |
| `node --test packages/shall-product/test/restoreDrill.test.js` (repo root) | 42 | 42 | 0 | 0 |

`node scripts/secret-scan.mjs` -> **passed: 2409 tracked text files, 0 findings**
(current tree, run after this file and the new test were added).
`git diff --check` -> **clean**. No full `npm test`, browser, live device,
network, Keychain or deploy was run.

## 4. Limits / what is NOT claimed

1. **W581-F2 remains OPEN.** This is a new design + tests awaiting independent
   audit; no independent audit has reviewed this HMAC layer. Do not close
   W581-F2 or claim R02/C4 acceptance from this worker.
2. **Symmetric MAC, not a signature.** Anyone who knows the backup passphrase
   can forge the tag. The passphrase is already sufficient to decrypt/rewrite
   the archive; no non-repudiation or protection from the passphrase holder is
   claimed. Losing the passphrase already loses the archive and also loses
   keyed verification.
3. **Verification needs the passphrase in memory.** No key/tag verification
   material is persisted, so unattended verification later is not possible
   without re-entering the same passphrase. The immediate apply path reuses the
   passphrase already supplied for restore.
4. **Unkeyed compatibility is honest but downgrade-visible only with a key.**
   `verifyRestoreRuntimeManifest`/`verifyRestoreAccountEvidence` without a
   passphrase keep the unkeyed consistency `ok:true` and **never** report
   `authenticated:true` (`authenticity.status` is `key-required` or
   `legacy-unkeyed`). The evaluator blocks keyed evidence without a passphrase
   (and blocks legacy when a passphrase is supplied). An attacker who can write
   the target can still strip the `authenticity` claim and rebuild the unkeyed
   chain; that is indistinguishable from historical legacy evidence to a
   verifier that supplies no key, and is therefore explicitly `legacy-unkeyed`.
   Callers that require keyed authenticity must supply the passphrase (the v7
   apply path does) and inspect `authenticity.authenticated`.
5. The keyed layer binds the report/manifest facts as serialized at restore
   time; the existing post-emission DB/file re-derivation remains the anchor
   that catches later target changes (unchanged). No new protection against a
   passphrase-holder rebuilding everything from scratch is claimed.
6. RTO/RPO, account-evidence quality, hardening coverage, concurrency and
   rollback remain as in the prior workstream docs; this worker touched none of
   that.

## 5. W686-F2-F1 strict follow-up (w687, 2026-12-24)

`v10-r02-w581-f2-strict-auth.md` supersedes the no-passphrase rows of §1
above: `verifyRestoreRuntimeManifest` / `verifyRestoreAccountEvidence` now
return `ok:false` (with `consistencyOk:true` and the explicit
`key-required`/`legacy-unkeyed` status) when unauthenticated; the adapter
rejects any unauthenticated runtime/account evidence; and
`evaluateServiceRestoreEvidence` always requires
`authenticity.authenticated === true`, so legacy-unkeyed evidence without a
passphrase is `blocked`, never `verdict:'pass'`. The passphrase-supplied v7
apply path is unchanged. W581-F2 remains OPEN pending independent audit.
