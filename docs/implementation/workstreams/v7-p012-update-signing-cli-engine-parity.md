# V7.1 P0-12 / SW-565 / W378-G2 — CLI + direct update engine signing-gate parity

**Status:** **FIXTURE_TESTED** (synthetic in-memory Ed25519 keys, temp roots; no network). The W378-G2 residual "CLI/direct `scripts/shall-updates.mjs` engine path is ungated" is closed at the tested boundary: `check`, `preview` and `apply` now verify the same detached signature gate as the owner update routes. **No production key/certificate is provisioned and no real release was signed**; W378-G2 stays **PARTIAL** pending independent validation and ledger update by the integrator. No GO claimed.
**Task:** `SW-565/P0-10/W378-G2` · **Branch:** `swarm/v7-p012-update-signing-cli-engine-parity` · **Base:** `d1a4d5c3`
**Worktree:** `.worktrees/worker-565-update-cli-signing` · **As of:** 2026-12-23 (Asia/Dubai)

## 1. What changed (scoped files)

| File | Change |
|---|---|
| `scripts/shall-updates.mjs` | Imports the existing shared `createUpdateSigningGate` from `apps/local-runtime/src/updateSigningGate.js`. `checkForUpdate`, `previewUpdate`, `applyUpdate` accept the same `updateSigningTrust` option as `createApp` and call the gate **before `workspace()`** (before lock/journal recovery/audit/consent/stage/apply writes). The gate is re-run inside the locked workspace; apply re-checks it at the consent boundary before `pending-consent.json` is consumed. Refusals preserve the owner-route codes/response shapes (`update_signing_unavailable`, `update_signature_*`, preview `blockers[{gate:'candidate'}]`, apply `candidate_integrity_failed` + `cause`). `runCli(argv, io, { updateSigningTrust })` threads trust; new opt-in `--trusted-keys <json-file>` reads `{ trustedKeys: [{ keyId, signerId, teamId, publicKey }] }` (regular file ≤256 KiB, validated by `normalizeUpdateSigningTrust`; bad/missing file → `update_signing_unavailable`). Help text documents the gate and its fail-closed default. No env reads, no default key, no unsigned mode. Manifest `too_large` and `manifest_invalid` parity uses the gate's existing validation. |
| `apps/local-runtime/src/updateSigningGate.js` | Adds an **in-process one-shot receipt**: a successful `verifySource/verifyPreview/verifyApply` call notes the gate instance which produced it (`takeUpdateEngineSigningGate(kind)`, `clearUpdateEngineSigningGateReceipt()`). The owner-route code (unchanged `app.js`) verifies then calls the engine without trust; the engine takes the receipt once, **re-runs the same gate over the on-disk candidate itself**, and clears it. Explicit-trust engine verifications never leave a reusable receipt. Invalid/absent receipt → `update_signing_unavailable`. Also returns `manifest_too_large` for an oversized manifest (engine parity; `manifest_invalid` otherwise). The gate remains read-only (same four `node:fs` read helpers; no write/network/process token added). |
| `apps/local-runtime/test/v7-p012-update-signing-cli-engine-parity.test.js` | **NEW**: 8 tests for the direct/CLI engine gate (fail-closed and read-only, no env/option bypass, positive direct flow, one-shot route receipt, field binding, tamper/consent survival, expiry at apply, CLI trust file/option). |
| existing update test fixtures | Related fixture updates only: `v64-updates.test.js` / `v64-appbundle-refuse.test.js` / `v64-bundle-ui.test.js` / `v64-update-center-ui.test.js` now sign their synthetic candidates and inject the synthetic `updateSigningTrust` through the engine; `v64-bundle-status.test.js` passes trust to its one direct `previewUpdate`. `v7-p012-update-signing-provenance-gate.test.js` and `v7-p012-update-signing-gate-validation.test.js` seed their "no-route-trust" cases through the engine with explicit trust, and the latter's now-superseded G2 residual assertion/test reflects the gate. |
| `docs/implementation/workstreams/v7-p012-update-signing-cli-engine-parity.md` | **NEW** this handoff. |

**Untouched:** `apps/local-runtime/src/app.js` (line count still 16276; route wiring unchanged), `v3-client`, restore/account/runtime build-info, manifest schema (inline `signing` still rejected), lockfile/dependency, real keys/certs/network. No production trust default was added.

## 2. Trust contract for the engine / CLI

```js
checkForUpdate({ root, source, now, updateSigningTrust })
previewUpdate({ root, candidateId, activeTasks, now, reserveBytes, updateSigningTrust })
applyUpdate({ root, candidateId, consentToken, activeTasks, now, reserveBytes, updateSigningTrust })
// updateSigningTrust = { trustedKeys: [{ keyId, publicKey, signerId, teamId }], now?: () => Date }
```

- `now` (engine option, ISO/Date/epoch) drives **both** the consent clock and (when trust has no `now`) the signature-expiry clock — a `--now` test/ops clock cannot bypass expiry.
- Trust is **only** an explicit caller argument, a `--trusted-keys` JSON file (CLI), or the one-shot in-process gate receipt just left by the owner route's verify call. There is **no default key, no `process.env` trust read, no `allowUnsigned`/`skipSignatureVerification` option**; unknown options are ignored.
- `trustedKeys` entries must each name a valid Ed25519 SPKI public key and exact `keyId` + `signerId` + `teamId`; empty/malformed/duplicate/RSA/wrong-algorithm registries and a bad clock are `update_signing_unavailable` (503-shaped refusal, `ok:false`).
- Missing trust on any of check/preview/apply → `{ ok:false, code:'update_signing_unavailable' }` **before** `workspace()` acquires the lock, recovers a journal, writes an audit row, removes a consent, stages, backs up or swaps anything.
- The route path is unchanged in `app.js`: route gate verifies → engine takes the one-shot receipt → engine calls the same gate again over the same root/source or staged candidate → clears the receipt. A second direct engine call without a fresh receipt fails closed.

## 3. What the signature binds (same verifier as owner routes)

`manifest.sig.json` detached Ed25519 envelope over the domain-separated payload: `algorithm`, `keyId`, signer id, team id, `channel`, `manifestSha256`, `version`, ordered artifact metadata digest (`path/target/sha256/bytes`), `issuedAt`, `expiresAt`; envelope `subject` values are cross-checked against the manifest and its bytes; the 64-byte signature must be canonical base64. Covered by the new suite through the direct engine:

| Field | Refusal code (check) |
|---|---|
| missing envelope | `update_signature_missing` |
| forged/invalid signature bytes | `update_signature_invalid` |
| key not in trust / signer or team mismatch | `update_signature_unknown_signer` |
| envelope channel ≠ manifest channel | `update_signature_channel_mismatch` |
| manifest bytes / version mismatch | `update_signature_manifest_mismatch` |
| artifact metadata digest mismatch | `update_signature_artifact_mismatch` |
| expired / not-yet-valid / bad timestamps | `update_signature_expired` / `update_signature_not_yet_valid` / `update_signature_invalid` |
| changed `keyId` (even to another trusted key with the same signer/team) | `update_signature_invalid` (keyId is signed) |
| artifact bytes tampered | `artifact_sha256_mismatch` |

Apply maps an integrity refusal to `code:'candidate_integrity_failed'`, `cause:<gate code>` (matching the owner route mapper); preview returns `consent:null`, `blockers:[{gate:'candidate',code,message}]`; check reports `available:false`.

## 4. Read-only and consent behaviour (verified by the new tests)

- No trust, empty/invalid registry or bad clock: whole update-root tree snapshot unchanged for check/preview/apply; no lock/stage/audit; seeded `pending-consent.json` still byte-present and its token still usable later; no backup/app/install write. `getStatus` still works without trust and is read-only.
- Staged artifact tamper after a successful preview: preview refuses `artifact_sha256_mismatch` with the same tree snapshot and the pending consent untouched; apply refuses `candidate_integrity_failed`/`cause:artifact_sha256_mismatch` **before** consuming the token; restoring the signed bytes lets the **same token** apply.
- Expiry is re-evaluated at apply with the engine clock: `update_signature_expired` is refused read-only with the consent untouched, no backup/audit; restoring the clock lets the same token apply.
- Env spoof (`SHALL_UPDATE_SIGNING_TRUST`, `..._TRUSTED_KEYS`, `..._DISABLED`, `..._SKIP`, `SHALL_UPDATE_ALLOW_UNSIGNED`, `SHALL_UPDATE_TRUSTED_KEYS`) and extra options (`allowUnsigned`, `skipSignatureVerification`, `skipSigning`, `unsigned`) are ignored. This includes a real child-process CLI spawn with a valid trust JSON in env: still `update_signing_unavailable`.
- No key material is committed: tests generate fresh in-memory Ed25519 key pairs (`updateSigningTestKit.js`); the source contains no PEM and no production key id.

## 5. Tests / evidence (final targeted runs, 2026-12-23 GST)

**No full `npm test` was run (keychain stop).** All runs were targeted, keychain-free test files.

| Run | Result |
|---|---|
| NEW `apps/local-runtime/test/v7-p012-update-signing-cli-engine-parity.test.js` | **8 tests, 8 pass, 0 fail, 0 skipped** |
| Target group (below) | **147 tests, 145 pass, 0 fail, 2 skipped** (both opt-in live E2E skips, not passes); exit 0 |
| `node --test --test-reporter=spec` files: `v64-updates`, `v64-appbundle-refuse`, `v64-bundle-ui`, `v64-update-center-ui`, `v64-bundle-status`, `v7-p012-update-signing-provenance-gate`, `v7-p012-update-signing-gate-validation`, `v7-p012-update-signing-cli-engine-parity`, `v64-updates-apply-e2e`, `v65-plugin-update-api`, `v7-p010-release-provenance-runtime`, `v7-p010-release-provenance-route`, `v7-p010-release-route-failclosed`, `v7-p010-release-route-failclosed-independent`, `v7-p010-release-route-independent` | exit 0 |
| Earlier same run plus `v64-app-bundle-updater` | **157 tests, 155 pass, 0 fail, 2 skipped**; exit 0 (that test rewrote its own tracked evidence file; the generated change was restored, not committed) |
| `npm run secret-scan` | **passed: 2092 tracked text files, 0 findings** |

The 2 skipped are the existing opt-in live E2E files (no Chromium/network run). No Keychain/SecureStore/credentials test was invoked; no full suite was run.

## 6. Residual limits (honest — not claimed fixed)

- **No production trusted key is provisioned and no release artifact is signed.** Default production behaviour still denies candidate updates (`update_signing_unavailable`) until an operator injects trust; the CLI `--trusted-keys` file is operator-supplied trust, not authenticated publisher provenance.
- No Apple `codesign`/`notarytool`/Gatekeeper, Windows Authenticode, certificate-chain, revocation, transparency-log or timestamp-authority verification; `releaseProvenance` is not consulted. The gate proves possession of an injected Ed25519 key and byte/metadata binding only.
- `W378-G2` is **not** declared independently verified by this workstream: the new gate path needs independent validation, and the ledger/checkpoint must be updated by the Lead/integrator. Matrix stays unchanged until then.
- The one-shot receipt is in-process only. It is not shared across processes and is cleared after one engine verification; a same-process caller that can already inject `updateSigningTrust` is outside this boundary (local code execution is out of scope).
- `W378-G4` (runtime build/commit channel/artifact observation) remains unchanged/PARTIAL; W378-G1/G3 statuses unchanged by this task.
- Existing unrelated evidence/fingerprint tests are not re-run or refreshed here; no full-suite baseline was taken.

## 7. Next steps for the Lead

1. Run an independent validation pass on the CLI/direct engine gate (new test plus existing route gate suites) before updating `W378-G2` in the ledger.
2. Decide the production trust provisioning path for CLI/operator use (signed trust registry / release pipeline); keep no key in the repo and no env trust.
3. Reconcile the historical `v7-p012-update-signing-gate-validation.md` residual text (its case 8 is now superseded by SW-565) when the ledger is refreshed; this file is the SW-565 evidence.
