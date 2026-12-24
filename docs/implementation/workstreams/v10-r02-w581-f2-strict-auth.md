# V10 R02 — W581-F2 strict no-key / legacy-unkeyed authenticity boundary

> **Status:** `BUILT` + targeted `VERIFIED_TEST` (local-only, keychain-free,
> synthetic temp fixtures). Addresses independent-audit finding **W686-F2-F1**
> (unauthenticated restore metadata could still produce `ok:true` / a `pass`
> verdict). **W581-F2 remains OPEN pending independent audit**; this is not
> R02/C4 acceptance, qualification, or a release GO. No push/PR/merge/fetch/gh,
> no credentials/Keychain/live data/network/deploy/spend, no full suite/browser.

**Task:** `R02-W581-F2-STRICT-AUTH` · **Worker:** `w687-r02-f2-strict`
**Branch:** `swarm/r02-f2-strict` · **Worktree:**
`.worktrees/worker-687-r02-f2-strict` · **Base (unchanged):**
`60a1a219e1ec4682e54cad1d992719946aab1aed` · **As of:** 2026-12-24 (Asia/Dubai)
**Scope guard:** only `apps/local-runtime/src/{isolatedRestoreService,restoreEvidenceAdapter}.js`,
their R02 tests, this follow-up doc and a pointer addendum in the w684 doc.
Ledger, CP, R01, UX/help and pins were not edited. W581-F3/F4/F1 behaviour was
not changed.

## 1. Problem (W686-F2-F1)

The w684 keyed HMAC layer verified authenticity only when a passphrase was
supplied. Without one:

- `verifyRestoreRuntimeManifest` / `verifyRestoreAccountEvidence` returned
  `ok:true, authenticated:false` with `authenticity.status` `key-required`
  (keyed evidence) or `legacy-unkeyed` (claim absent);
- `verifyServiceRuntimeManifest` / `verifyServiceAccountEvidence` only rejected
  **keyed-unverified** evidence, so legacy-unkeyed evidence kept `ok:true` and
  its runtime/account evidence was attached;
- `evaluateServiceRestoreEvidence` only required verification when evidence was
  keyed or a passphrase was supplied, so a keyed claim stripped + re-hashed to
  legacy-unkeyed produced `verdict:'pass'` with 0 blockers.

A caller that read only `.ok` or `.verdict` therefore accepted unauthenticated
metadata, and a stripped claim was indistinguishable from historical legacy
evidence to a no-key verifier.

## 2. Exact changed semantics

| API | Before | After (this change) |
|---|---|---|
| `verifyRestoreRuntimeManifest({ targetDir, passphrase? })` | `ok:true` whenever the structural/manifest checks passed, even with `authenticated:false` | `ok` is **`authenticity.authenticated === true`** (keyed HMAC verified with the backup passphrase). Without a passphrase it returns `ok:false, consistencyOk:true, authenticated:false` with the explicit `authenticity.status` (`key-required` for keyed evidence, `legacy-unkeyed` when no claim). It still throws `ERR_RESTORE_AUTHENTICITY_FAILED` on wrong key/tamper and `ERR_RESTORE_AUTHENTICITY_UNKEYED` for legacy evidence when a passphrase is supplied. A new informational `consistencyOk:true` field means the structural/consistency checks passed (the result is still not accepting). |
| `verifyRestoreAccountEvidence({ targetDir, passphrase? })` | same as above | same as above (`ok:false, consistencyOk:true, authenticated:false`, explicit `authenticity.status`). |
| `verifyRestoreEvidenceAuthenticity({ targetDir, passphrase? })` | unchanged | unchanged: already `ok:true` only for `authenticated:true`/`keyed-verified`; legacy is `ok:false, keyed:false, status:'legacy-unkeyed'`; keyed without a key is `key-required`. |
| `verifyServiceRuntimeManifest(manifest, { targetAfter, targetDir, passphrase? })` | added `runtime_manifest_authenticity_unverified` only when `keyed === true && authenticated !== true` | adds `runtime_manifest_authenticity_unverified` for **any** `authenticity.authenticated !== true`. Legacy-unkeyed evidence without a key is now also unverified: `ok:false`, `runtime:null` (evidence omitted, fail closed). Keyed-without-key behaviour is unchanged. |
| `verifyServiceAccountEvidence(report, {...})` | rejected only keyed-unverified (`account_evidence_authenticity_unverified`) | rejects **any** `authenticity.authenticated !== true` with `account_evidence_authenticity_unverified`; `sourceAccount`/`targetAccount` null and the unverified `authenticity` object is returned for visibility. Legacy-unkeyed without a key now also returns no account evidence. |
| `evaluateServiceRestoreEvidence({...})` | `requiresVerification = authenticity.keyed === true \|\| passphraseSupplied`; legacy-unkeyed without a passphrase could be `verdict:'pass', blockers:[]` | **always** requires `authenticity.authenticated === true`. Otherwise `verdict:'blocked', ok:false`, `restore_authenticity_unverified` blocker, `diff.identical:false`, `authenticity` attached. The blocker now also carries `authenticityStatus` (`key-required`, `legacy-unkeyed`, `failed`, `unavailable`, ...). Explicit legacy/key-required status stays visible, but never yields a pass or a 0-blocker verdict. |
| v7 apply (`v7RestoreWiring.js`) | already supplied the in-memory passphrase to all three calls | unchanged; continues to pass with a correct key and block unauthenticated/wrong/legacy cases. |

No passphrase, derived key, key-check value or new persisted material is
stored or returned. The HKDF-SHA256 / HMAC-SHA256 construction, descriptor
shape, fresh per-restore salt and all `ERR_RESTORE_AUTHENTICITY_*` error codes
are unchanged.

## 3. Files changed

Product source (2):

| Path | Change |
|---|---|
| `apps/local-runtime/src/isolatedRestoreService.js` | raw verifiers return `ok: authenticity.authenticated === true`; add `consistencyOk:true`; updated JSDoc. |
| `apps/local-runtime/src/restoreEvidenceAdapter.js` | adapter runtime/account verifiers reject any unauthenticated evidence; evaluator always requires `authenticated === true`; blocker carries `authenticityStatus`; account-unverified result includes `authenticity`. |

Tests: new focused file
`apps/local-runtime/test/v10-r02-w581-f2-strict-auth.test.js` (2 tests):

1. `W687-F2-STRICT 1/2` — keyed evidence **without** a passphrase:
   raw authenticity = `key-required`, raw runtime/account verifiers =
   `ok:false, consistencyOk:true, authenticated:false`, adapter omits
   runtime/account evidence with `*_authenticity_unverified`, evaluator is
   `blocked` with `restore_authenticity_unverified` and `authenticityStatus`
   `key-required`; then the **correct backup passphrase** yields raw/adapter
   `ok:true, authenticated:true`, `keyed-verified`, and evaluator `pass` with
   0 blockers. Asserts no passphrase/derived-key material is stored/returned.
2. `W687-F2-STRICT 2/2` — a keyed claim **stripped + re-hashed** is
   `legacy-unkeyed` at the raw authenticity API; raw runtime/account verifiers
   are `ok:false, consistencyOk:true` (never accepting); adapter returns
   `*_authenticity_unverified` + no runtime/account evidence; evaluator is
   `blocked` with `restore_authenticity_unverified` + `authenticityStatus`
   `legacy-unkeyed` **without a key**. With a passphrase the verifiers throw
   `ERR_RESTORE_AUTHENTICITY_UNKEYED` and the evaluator stays blocked with the
   legacy status visible.

Existing R02 tests updated for the new `ok`/verdict semantics (20 files):
the tests previously asserting `ok:true` on no-key keyed/legacy evidence or
`verdict:'pass'` for legacy-unkeyed now pass the correct backup `PASSPHRASE`
for legitimate acceptance checks, and where a test deliberately exercises the
unkeyed-consistency path it asserts `ok:false, consistencyOk:true` and the
explicit `key-required`/`legacy-unkeyed` status, with the evaluator `blocked`.
Affected files: `v10-r02-account-security-model`,
`v10-r02-authoritative-restore-verifier`, `v10-r02-disposable-restore-rehearsal`,
`v10-r02-isolated-restore-hardening-wiring-validation`,
`v10-r02-isolated-restore-hardening`, `v10-r02-recovery-proof-current`,
`v10-r02-recovery-proof-independent-audit`,
`v10-r02-restore-durable-jobs-hardening`, `v10-r02-runtime-manifest-proof`,
`v10-r02-runtime-manifest-validation`, `v10-r02-w581-f2-keyed-authenticity`,
`v10-r02-w581-f2-keyed-independent-audit`,
`v10-r02-w581-f3-independent-validation`,
`v10-r02-w581-f3-r12-revalidation`, `v10-r02-w581-f3-revalidation`,
`v10-r02-w581-f3-value-scan`, `v10-r02-w581-f4-independent-audit`,
`v10-r02-w581-f4-preview-hardening`,
`v10-r02-w581-f4-remain-independent-audit`,
`v10-r02-w581-f4-remaining-hardening` (all under `apps/local-runtime/test`).
No `W581-F3`/`W581-F4`/`W581-F1` product behaviour was changed.

## 4. Verification (targeted, keychain-free, local)

All commands from `apps/local-runtime` unless noted; synthetic temp dirs only;
Node v24.15.0 · macOS arm64.

| Command | Result |
|---|---|
| `node --test test/v10-r02-w581-f2-strict-auth.test.js` | **2 tests · 2 pass · 0 fail** |
| `node --test $(ls test/v10-r02-*.test.js \| grep -v -E 'account-security-browser-e2e\|account-security-runtime-ui-validation\|account-terminal-rtl-validation')` | **33 files · 166 tests · 163 pass · 3 skipped (opt-in) · 0 fail** |
| the 3 opt-in files with `SHALL_V10_R02_BACKUP_DRILL=1`, `SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1`, `SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION=1` and `*_EVIDENCE` paths in a temp dir | **3 tests · 3 pass · 0 fail** |
| `node --test packages/shall-backup/test/*.test.js` (repo root) | **65 tests · 65 pass · 0 fail** |
| `node --test packages/shall-product/test/restoreDrill.test.js` (repo root) | **42 tests · 42 pass · 0 fail** |
| `node scripts/secret-scan.mjs` (repo root, staged tree) | **passed — 2418 tracked text files, 0 findings** (current tree only) |
| `git diff --check` | **clean** |

No full `npm test`, browser, live device, network, Keychain or deploy was run.
The opt-in restore-drill test wrote `apps/local-runtime/tmp/<run>/receipts.json`
inside the worktree; that untracked directory was removed before commit.

## 5. Residual boundaries (unchanged / still open)

1. **W581-F2 remains OPEN awaiting independent audit.** W686-F2-F1 is a Low
   downgrade-boundary finding; this change makes the default no-key path fail
   closed, but it is not an independent verification or acceptance.
2. **Symmetric MAC, not a signature.** Anyone holding the backup passphrase can
   recompute/replace the HMAC tag after editing report/manifest facts (w686
   audit `F3`, reproduced by its test 5). There is no OS/hardware-held key, no
   host attestation and no non-repudiation. Passphrase holders are already
   able to decrypt/rewrite the archive.
3. **Salt is public and merely fresh per restore.** A 32-byte random salt is
   stored in the descriptor; it provides domain freshness, not secrecy.
   Cross-target replay of an authenticity block still fails (the claim binds
   the unsigned tip receipt + report bytes); the salt alone is not an
   anti-replay secret.
4. **Stripping is indistinguishable from genuine legacy evidence without the
   key.** After stripping the claim and re-hashing, the status is explicitly
   `legacy-unkeyed`; a no-key caller now gets `ok:false` / `blocked`, and a
   passphrase-holder verifier throws `ERR_RESTORE_AUTHENTICITY_UNKEYED`.
   Historical legacy evidence can therefore never be accepted by the default
   path — honest compatibility is visibility only, not acceptance.
5. **Verification still needs the passphrase in memory.** The immediate v7
   apply path reuses the owner-supplied apply passphrase; unattended later
   verification without re-entering it is not possible (no stored key).
6. **A backup-passphrase holder can re-tag a fully consistent rewrite**
   (symmetric boundary above); the existing source/target DB re-derivation
   remains the independent anchor and was not changed. RTO/RPO, account
   evidence quality, hardening coverage, concurrency and rollback are as in the
   prior workstream docs and were not touched here.
