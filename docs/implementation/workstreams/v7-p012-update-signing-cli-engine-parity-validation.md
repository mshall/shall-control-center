# V7.1 P0-12 / SW-571 / W378-G2 / R05 — independent validation of CLI/direct update-engine signing-gate parity

**Status:** **VALIDATION_ONLY · INDEPENDENT_FIXTURE_TESTED · PASS** — the SW-565 CLI/direct engine gate holds at the tested boundary; **0 new actionable findings**. **W378-G2 CLI/direct parity is validated at this fixture-tested boundary** (closure/ledger update remains the Lead/integrator's decision). **No GO is claimed**: there is still **no production trusted key or signed release**, no codesign/notarization/Authenticode, no certificate chain/revocation/TSA, and `releaseProvenance` is not consulted.
**Task:** `SW-571/P0-10/W378-G2/R05` · **Branch:** `swarm/v7-p012-update-signing-cli-engine-parity-validation` · **Base / validated commit:** `0065c24ed6422d9aae968ced83c83e1481faa624` (SW-565 merge; implementing change `e88cc8ea`; pre-fix comparison `d1a4d5c3`).
**Worktree:** `.worktrees/worker-571-update-cli-audit` · **As of:** 2026-12-23 (Asia/Dubai) · **No source edits.**

## 1. Scope — new files only, independent validation

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-p012-update-signing-cli-engine-parity-validation.test.js` | **NEW** independent validation suite: 8 tests covering static contract, default deny/read-only, env + child-CLI bypass attempts, positive direct/CLI flow, source binding matrix, staged tamper/expiry/replay, one-shot receipt and real owner routes. |
| `docs/implementation/workstreams/v7-p012-update-signing-cli-engine-parity-validation.md` | **NEW** this handoff. |
| `reports/evidence/v7-p012-update-signing-cli-engine-parity-validation-2026-12-23.json` | **NEW** machine-readable evidence (hashes, counts, matrix, pre-fix sensitivity, assertion-integrity table, limits). |

`git diff` for tracked files is empty; the commit contains only these three new files. Read-only review covered `scripts/shall-updates.mjs`, `apps/local-runtime/src/updateSigningGate.js`, `apps/local-runtime/src/app.js`, `packages/shall-product/src/updateSigning.js`, the SW-565 test/doc, and the SW-495 assertion change.

## 2. Independence

- **Synthetic keys only.** The new suite generates fresh Ed25519 key pairs with `node:crypto.generateKeyPairSync('ed25519')` per test process (three keys: primary, other identity, and a second key sharing the primary signer/team). Private keys never leave test-process memory. No production key, certificate, network fetch, download or installer is used.
- **No reuse of `updateSigningTestKit.js`.** The new suite reconstructs the documented domain-separated payload from `updateSignaturePayload`'s contract, independently computes the artifact digest, asserts byte equality with the exported `updateSignaturePayload` on every sign, and constructs every tamper/refusal itself.
- **Real engine and real routes.** Direct calls import the actual `scripts/shall-updates.mjs` exports; child-process checks use a real `node scripts/shall-updates.mjs` spawn; route validation uses a real `createApp` runtime over temp SQLite (all migrations), a temp `dataDir`, a loopback test IdP and an owner session. Update roots are temp `initializeInstall` roots with synthetic owner data only. All files live under temp dirs and are removed after each test.
- **Whole-root side-effect proof.** Refusal tests compare a deterministic snapshot of the whole update root (every directory/file mode, size and SHA-256; symlinks) before/after, plus staged candidate counts, pending-consent existence, backup list, installed version and app bytes where relevant.

## 3. Test results (final, 2026-12-23 GST)

**No full `npm test` was run and no Keychain/SecureStore/credentials test was run or inspected** (keychain stop). Only targeted keychain-free files were executed.

| Run | Result |
|---|---|
| **NEW** independent suite `v7-p012-update-signing-cli-engine-parity-validation.test.js` | **8 tests, 8 pass, 0 fail, 0 skipped**, exit 0, ~3.1 s |
| Targeted update/signing group: new suite + SW-565 parity/provenance/gate-validation + `v64-updates`, `v64-appbundle-refuse`, `v64-bundle-ui`, `v64-update-center-ui`, `v64-bundle-status`, `v64-updates-apply-e2e`, `v65-plugin-update-api`, `v7-p010-release-provenance-runtime`, `v7-p010-release-provenance-route`, `v7-p010-release-route-failclosed`, `v7-p010-release-route-failclosed-independent`, `v7-p010-release-route-independent` | **155 tests, 153 pass, 0 fail, 2 skipped**, exit 0, ~17.9 s |
| `npm run secret-scan` (after staging the three new files) | **passed: 2114 tracked text files, 0 findings** (current tree only), exit 0 |

The 2 skipped tests are existing opt-in live Chromium E2E tests (`v64-bundle-ui` D08 and `v64-updates-apply-e2e` V6.4 §8; env flags unset). They are **skipped, not passes**. No new tests are skipped.

## 4. Independent case matrix

| # | Case | Result / exact evidence |
|---|---|---|
| 1 | **Static contract** | Engine imports `../apps/local-runtime/src/updateSigningGate.js`; exactly 3 `beginSigningGate` calls; each gate precedes `return workspace(`; `finalCheck` exists; locked re-checks compare observed manifest digests. Engine has no `process.env` read and none of `SHALL_UPDATE_SIGNING*`/`SHALL_UPDATE_ALLOW_UNSIGNED`/`allowUnsigned`/`skipSignatureVerification`; gate has no env/skip name, imports only `node:crypto`, `node:path` and read-only fs helpers (`lstatSync`, `readFileSync`, `readdirSync`, `realpathSync`), no write/process/network/keygen helper. `app.js` still has exactly 3 route gate calls, each before its engine call; route blocks pass **no** `updateSigningTrust` to the engine (receipt path); status/rollback/channel never consult the gate; `createApp` default `updateSigningTrust = null`; `createUpdateSigningGate(null/{}/[])` all have `available === false`; no PEM/private/public key/certificate bytes or generated key id in app.js/gate/engine/pure verifier. |
| 2 | **Absent / bad trust fails closed read-only** | Seed a verified staged candidate + pending consent with injected trust; then no-trust `check`, `preview`, `apply` → `update_signing_unavailable` (preview `consent:null`, `blockers[{gate:'candidate'}]`; apply `autoInstall:false`), whole root snapshot unchanged, no lock, backup list empty, version 1.0.0, app bytes unchanged, pending consent still present and **the same token applies after valid trust is supplied**. `getStatus` works read-only without trust. 9 invalid trusts (`null`, `{}`, empty, missing fields, duplicate key, wrong algorithm, bad PEM, P-256 key, invalid clock) are all refused read-only at check; empty/wrong trusts also refuse preview and apply read-only. |
| 3 | **Env / skip-option bypass** | `SHALL_UPDATE_SIGNING_TRUST`, `_TRUSTED_KEYS`, `_DISABLED`, `_SKIP`, `_ALLOW_UNSIGNED`, `SHALL_UPDATE_TRUSTED_KEYS`, `SHALL_UPDATE_TRUST`, `SHALL_UPDATE_SIGNATURE_REQUIRED` set in process → no-trust check still `update_signing_unavailable` read-only. Anonymous `allowUnsigned`/`skipSignatureVerification`/`skipSigning`/`unsigned`/`skipVerify`/`requireSignature:false` cannot supply trust or accept an unsigned candidate (`update_signature_missing`) read-only. A real child CLI with the signing env spoof is refused at check, preview and apply (`update_signing_unavailable`, exit 1, root snapshot unchanged, consent preserved). `--allow-unsigned` child is `invalid_arguments` exit 2 before engine work. Even with a valid `--trusted-keys` file, env skip values cannot make an unsigned candidate pass (`update_signature_missing`). |
| 4 | **Positive synthetic trust** | Direct engine with own Ed25519 trust: `check` 200/ok/available with correct candidate id and `manifestDigest`; staged signature + manifest are byte-identical copies; `preview` issues a 64-hex one-time token; `apply` reaches 1.1.0, app content installed, owner data preserved; `getStatus` 1.1.0; fetch trap records **0** calls. Fully spawned child CLI with an explicit `--trusted-keys` JSON file completes check→preview→apply to 1.1.0 with owner data preserved and **0** fetch calls. Bad JSON, missing file, empty `trustedKeys` file all return `update_signing_unavailable`, exit 1, read-only. |
| 5 | **Source binding matrix (22 cases)** | Exact refusal code, `available:false`, whole-root snapshot unchanged, empty staged counts, no lock for every case: missing envelope `update_signature_missing`; malformed JSON/schema/algorithm/short signature `update_signature_invalid`; unknown keyId `update_signature_unknown_signer`; changed keyId to another **trusted** key with same signer/team `update_signature_invalid`; signer id/team id mismatch `update_signature_unknown_signer`; envelope channel≠manifest `update_signature_channel_mismatch`; validly signed beta candidate on stable install `channel_mismatch`; manifest notes/version changed after signing `update_signature_manifest_mismatch`; envelope subject version changed `update_signature_manifest_mismatch`; envelope subject artifactsDigest changed `update_signature_artifact_mismatch`; artifact metadata target changed with stale signed artifactsDigest `update_signature_artifact_mismatch`; artifact bytes tampered same length `artifact_sha256_mismatch`; artifact size changed `artifact_size_mismatch`; expired `update_signature_expired`; future issuedAt `update_signature_not_yet_valid`; expiresAt not after issuedAt `update_signature_invalid`; forged signature byte `update_signature_invalid`. |
| 6 | **Staged tamper / missing signature / manifest swap / expiry / replay** | After a valid preview token: tamper staged artifact → preview `artifact_sha256_mismatch` (`consent:null`, candidate blocker) and apply `candidate_integrity_failed`/`cause:artifact_sha256_mismatch`, both read-only with consent intact; restore bytes → token usable. Remove staged signature → preview `update_signature_missing`, apply raw `update_signature_missing` (no integrity remap), read-only. Swap staged manifest notes → preview `candidate_id_mismatch`, apply `candidate_integrity_failed`/`cause:candidate_id_mismatch`, read-only. Restore → apply with clock past `expiresAt` → `update_signature_expired` read-only (consent still present, no backup/audit, version 1.0.0); restoring clock lets **the same token** apply once to 1.1.0 with owner data preserved. Replaying that consumed consent token → `consent_required`, no second backup/apply, version stays 1.1.0. |
| 7 | **One-shot receipt (route-shaped, shared gate)** | Failed verify (wrong trusted key) issues no receipt → no-trust engine still `update_signing_unavailable`. Explicit-trust engine verify leaves no reusable receipt. `gate.verifySource` then engine check without trust succeeds once; second direct check → `update_signing_unavailable` read-only. A fresh check receipt cannot authorize preview or apply (`update_signing_unavailable`; no consent; root unchanged). Full route-shaped flow: `verifyPreview`→engine preview, second preview no trust → unavailable; `verifyApply`→engine apply to 1.1.0; further apply without fresh receipt → unavailable. Failed verify on unsigned candidate creates no receipt. A `verifyApply` `ok:true/skipped` result (no pending consent) does **not** authorize an unsigned apply: engine returns `consent_required`, version stays 1.0.0. |
| 8 | **Real owner routes (createApp)** | With synthetic trust + fixed route gate clock, `POST /api/v1/updates/check` (sourceDir 'good') → 200 `ok:true/available:true`, candidate staged; direct no-trust engine check replay afterwards → `update_signing_unavailable` read-only. `POST preview` → 200 token; direct no-trust preview replay → `update_signing_unavailable` read-only, consent preserved. `POST apply` → 200 `toVersion:1.1.0`, app content + owner data correct; direct no-trust apply replay → `update_signing_unavailable` read-only. Tampered source route check → 200 `ok:false`, `artifact_sha256_mismatch`; following direct no-trust check → `update_signing_unavailable` read-only (no receipt issued by failed route verify). |

## 5. Pre-fix sensitivity (`d1a4d5c3`)

- `git show d1a4d5c3:scripts/shall-updates.mjs` has **0** matches for `updateSigningGate|verifyUpdateSignatureEnvelope|beginSigningGate|updateSigningTrust`; it only imports `UPDATE_SIGNATURE_FILENAME`/`MAX_BYTES` for staging copies.
- Runtime sensitivity: extracted the three `d1a4d5c3` blobs (`scripts/shall-updates.mjs`, `packages/shall-product/src/updatePolicy.js`, `packages/shall-product/src/updateSigning.js`) with `git archive` into a temp dir and ran the old engine on an **unsigned** temp candidate. Result: `init ok`, `check ok`, `preview ok`, `apply ok`, `toVersion:1.1.0` — the old direct path genuinely accepted an unsigned candidate. At validated HEAD the same shape is refused without trust (`update_signing_unavailable`) and with explicit trust but no signature (`update_signature_missing`), both read-only (cases 2, 3, 5). This is the sensitivity control for the SW-565 fix; it is not a new regression.

## 6. Fixture updates did not weaken assertions

Reviewed `git diff d1a4d5c3..0065c24e -- apps/local-runtime/test/...` and compared assertion/test counts before vs after:

| Fixture | Assert count old → new | `test(` count old → new | skip markers old → new |
|---|---|---|---|
| `v64-updates.test.js` | 393 → 393 | 18 → 18 | 0 → 0 |
| `v64-appbundle-refuse.test.js` | 105 → 105 | 9 → 9 | 0 → 0 |
| `v64-bundle-ui.test.js` | 326 → 326 | 12 → 12 | 1 → 1 |
| `v64-update-center-ui.test.js` | 563 → 563 | 22 → 22 | 0 → 0 |
| `v64-bundle-status.test.js` | 80 → 80 | 5 → 5 | 0 → 0 |
| `v7-p012-update-signing-provenance-gate.test.js` | 114 → 114 | 7 → 7 | 0 → 0 |
| `v7-p012-update-signing-gate-validation.test.js` | 210 → 218 | 8 → 8 | 0 → 0 |

- Fixtures now sign synthetic candidates and pass synthetic trust explicitly; existing negative assertions are unchanged (the only removed `assert.equal(engine.includes('verifyUpdateSignatureEnvelope'), false)` was SW-495's "engine is ungated" residual, **replaced** by positive shared-gate-import/injected-trust assertions, plus stronger no-trust + unsigned refusal assertions in the same case).
- `v64-updates`'s workflow-import allowlist was extended by the one new local `../apps/local-runtime/src/updateSigningGate.js` import; the exact allowlist is still asserted (and the gate's own dependency closure was reviewed: fs read-only/crypto/path/policy/signing only). No test was removed or skipped. All 144 unchanged-target tests in the group pass; the only 2 skips are pre-existing opt-in Chromium E2E.

## 7. Findings

**New actionable findings: 0** in the SW-565 implementation at the tested boundary. No source change is requested.

Non-blocking observations (not filed as findings):

- The gate's one-shot receipt is a process-global module slot, set only on a successful verify and consumed by the next same-kind engine entry. `verifyApply` returning `ok:true/skipped` (no/invalid/mismatched pending consent) still notes an apply receipt; the engine takes it, re-runs the same gate (also skipped), then refuses at its own consent check (`consent_required`/`consent_invalid`) without installing or consuming anything. Independent case 7 confirms this cannot authorize an unsigned apply; case 2/3 confirm absent/bad trust never reaches this path (unavailable before workspace). A valid-trust apply with no pending consent is the pre-existing engine audit/consent refusal, not a signing bypass.
- Code read: a failed verify does not clear an already-unconsumed successful receipt (the slot is only overwritten on success/taken by the engine). This is **not reachable through the current owner routes**: each successful verify is followed synchronously (no `await` between) by the engine call that consumes the receipt, and the engine always re-verifies the on-disk candidate with the same trust. No action requested; noted for completeness.

## 8. Limits of this validation

- Synthetic in-memory Ed25519 keys only. **No production trusted key or signed release exists**; default production behavior remains deny (`update_signing_unavailable`) until an operator injects trust. The `--trusted-keys` file is operator-supplied trust, not authenticated publisher provenance.
- No Apple `codesign`/`notarytool`/Gatekeeper, Windows Authenticode, certificate chain, revocation, transparency-log or timestamp-authority verification; `releaseProvenance` is not consulted. No real download/network/installer/`.app` bundle; temp roots + synthetic owner data only.
- Single-process, synchronous flows with fixed/injected clocks; no concurrency/TOCTOU race stress, fuzzing or adversarial filesystem mutation during verification. The gate is read-only by import/source review and whole-root snapshots, which is not a race proof. Receipt state is process-local by design.
- No full `npm test`/workspace baseline was run (keychain stop); only the listed keychain-free targeted files. No Keychain/SecureStore/credentials test was invoked. The 2 skipped opt-in live Chromium E2E tests are not passes. Unrelated evidence/fingerprint tests were not rerun or refreshed.
- Ledger/matrix rows were not edited by this validation; the Lead/integrator decides whether to record the CLI/direct parity residual as closed at this fixture-tested boundary. Overall W378-G2 still carries production trust/key provisioning and release-signing/codesign residuals; no GO.

## 9. Next steps for the Lead

1. If accepted, update the ledger/checkpoint to record the SW-571 independent PASS for CLI/direct parity (validation only, 8 new tests; sourced in the evidence JSON) while keeping the production-key/codesign/`releaseProvenance` residuals and **no GO**.
2. Keep `W378-G2` production trust provisioning as a separate Owner/Lead decision: no default key, no environment trust, no unsigned mode was introduced.
3. Do not run a full test suite under the keychain stop; use the targeted keychain-free command in the evidence.
