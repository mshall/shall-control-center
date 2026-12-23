# V7.1 P0-12 / SW-495 / W378-G2 / R05 — independent validation of the update signing/provenance gate

**Status:** **VALIDATION_ONLY · INDEPENDENT_FIXTURE_TESTED · PASS** — the SW-484 gate holds on the owner update routes; **0 new findings**. **W378-G2 remains open beyond the route boundary** (CLI/direct engine ungated; no production key/certificate/release signing), **W378-G3 is still partial** (no certificate chain/codesign identity), **W378-G4 is still open** (no runtime build/commit observation).
**Task:** `SW-495/P0-10/W378-G2/R05` · **Branch:** `swarm/v7-p012-update-signing-gate-validation` · **Base / validated source commit:** `a823ff347364d4b40ed28ceb95aec8ba80271797` (merge of SW-484; implementing change `26f86857`).
**Worktree:** `.worktrees/worker-495-signing-gate-audit` · **As of:** 2026-12-23 (Asia/Dubai) · **No GO claimed.**

## 1. Scope — new files only, no source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-p012-update-signing-gate-validation.test.js` | **NEW** independent validation test: 8 cases, own node:crypto Ed25519 key generation and own envelope/payload builder (does not import the SW-484 test kit). |
| `docs/implementation/workstreams/v7-p012-update-signing-gate-validation.md` | **NEW** this handoff. |
| `reports/evidence/v7-p012-update-signing-gate-validation-2026-12-23.json` | **NEW** machine-readable evidence (hashes, counts, code matrix, residual limits). |

No production source, test, doc, migration, dependency or lockfile was modified. `git diff` is empty for tracked files; the commit contains only these three new files. Read-only review covered `apps/local-runtime/src/app.js`, `apps/local-runtime/src/updateSigningGate.js`, `packages/shall-product/src/updateSigning.js`, `packages/shall-product/src/updatePolicy.js`, `packages/shall-product/src/releaseProvenance.js`, `scripts/shall-updates.mjs`, and the SW-484 test/doc.

## 2. Independence of this validation

- **Synthetic keys only.** Two fresh Ed25519 keypairs are generated per test process with `node:crypto.generateKeyPairSync('ed25519')`; the SPKI public PEM is injected via `createApp({ updateSigningTrust: { trustedKeys } })`. Private keys never leave test-process memory and no key material is written to disk or committed.
- **No reuse of the SW-484 fixture helper.** The new file does not import `updateSigningTestKit.js`. It reconstructs the domain-separated payload from the documented contract and asserts byte equality with the exported `updateSignaturePayload`; it signs with `node:crypto.sign`. This independently exercises the same envelope binding while constructing every tamper itself.
- **No certificate exists in this contract.** `normalizeUpdateSigningTrust` takes a raw Ed25519 public key + pinned `signerId`/`teamId`; there is no X.509 certificate, chain, revocation list, timestamp authority or transparency log. The test asserts no `BEGIN ... KEY/CERTIFICATE` material is bundled and reports the missing certificate identity as residual W378-G3, not as a claim.
- **Real runtime, temp everything.** Every runtime is `createApp` with a temp SQLite file (through all ≥67 migrations), temp `dataDir`, `autoStartScheduler:false`, loopback test IdP, and a real owner session over `app.request`. The update root is a temp `initializeInstall` root with synthetic owner data only; the candidate is local synthetic content. No production key, real download, network fetch, real installer or real owner data is used.
- **Whole-root side-effect proof.** For every refused route the test compares a deterministic snapshot of the entire update root (every file's sha256/bytes/mode, every directory, symlinks) before and after, including `state/audit.json`, `state/update.lock`, `state/candidates/**`, `state/pending-consent.json`, `state/backups/**`, `state/journal.json`, `app/**` and `data/**`. It also checks `stagedCounts(root)`, backup count, pending-consent existence and the installed version.

## 3. Test results

| # | Independent case | Result |
|---|---|---|
| 1 | Static contract: `app.js` must be exactly **16276** lines; one gate construction; exactly 3 `verifySource/verifyPreview/verifyApply` calls; each before its engine call; status/rollback/channel blocks never consult the gate; gate imports only read-only FS+crypto; no bundled key; G3/G4/G2 residual source checks | PASS |
| 2 | No trust (`updateSigningTrust:null`): GET status 200 read-only; check **503 `update_signing_unavailable`**; engine-seeded staged candidate → preview/apply **503** with seeded root snapshot unchanged, 0 backups; 9 invalid registries + invalid clock all fail closed | PASS |
| 3 | Independently signed candidate: check → preview → apply accepts the staged candidate (version 1.0.0 → 1.1.0, owner data preserved, backup + consumed consent, 0 fetch calls); a second runtime with `null` trust still serves GET status and a healthy rollback to 1.0.0 | PASS |
| 4 | 24-case source-candidate tamper/trust matrix at check: exact expected code for every case; whole-root snapshot unchanged and nothing staged after every refusal | PASS |
| 5 | Staged artifact tamper: preview returns `artifact_sha256_mismatch` (consent null, candidate blocker) read-only; apply returns `candidate_integrity_failed` / `cause:artifact_sha256_mismatch` before token consumption/backup; restoring pristine bytes lets the same token apply | PASS |
| 6 | Staged manifest/envelope tamper matrix: 12 preview cases with exact codes and unchanged tree (incl. unlink of manifest/signature/artifact); 6 apply cases with `candidate_integrity_failed` + cause mapping for integrity codes and raw signature codes otherwise; token survives all refusals and then applies | PASS |
| 7 | Injected-clock expiry: valid check/preview, advance clock past `expiresAt` → apply returns `update_signature_expired`, tree/consent/backups unchanged; restoring the clock lets the same pending token apply | PASS |
| 8 | Residual G2 characterisation: direct `scripts/shall-updates.mjs` engine still accepts an unsigned candidate in a temp root (check → preview → apply) — documented residual, not a new regression | PASS |

**Result: 8 tests, 8 pass, 0 fail, 0 skipped, exit 0.**

## 4. Requirement → evidence

| Requirement | Evidence (independent test) |
|---|---|
| unsigned / no trust → 503 `update_signing_unavailable` before any engine/staging side effect | Case 2: check 503 with empty root snapshot; engine-seeded candidate → preview 503 and apply 503 with the seeded snapshot unchanged; 0 backups; GET status still 200 and read-only. Also cases 4 (`update_signature_missing` at check) and 6 (missing signature at preview/apply). |
| valid signed manifest → check/preview/apply accepts synthetic staged candidate | Case 3: real owner loopback, injected public PEM, check 200 `available:true`, preview consent token, apply 1.1.0, staged signature copied byte-identically, synthetic content installed, synthetic owner data preserved. |
| tampered artifact bytes/digest/version/channel/expiry/unknown key/signer/team mismatch/wrong schema/signature → exact codes, zero write/stage/lock/audit | Case 4's 24-case matrix (see §5) with snapshot equality; case 5/6 staged re-verification; case 7 expiry at apply. |
| `app.js` 16276 lines + static gate placement | Case 1: exact line count; route-order checks; `verify*` before `checkUpdatesNow/previewUpdates/applyUpdates`; zero gate calls in status/rollback/channel; import/read-only/no-key static checks. |
| rollback / GET unchanged | Case 3: second runtime with `updateSigningTrust:null` returns GET status 200 (read-only snapshot unchanged) and rolls back 1.1.0 → 1.0.0 with `dataPreserved:true`; case 1 asserts those route blocks do not call the gate. |
| negative controls | Case 2: 9 invalid trust registries (absent/empty/missing fields/duplicate/wrong algorithm/bad PEM/RSA/blank signer) stay `available:false`; invalid clock → 503. Cases 4–7: unsigned/unknown key/forged signature/future/expired/wrong schema/channel/digest/size etc. all refuse. |
| no production key / no real download / no real install | Case 1: no `BEGIN` key/cert text or generated key id/key bytes in reviewed sources. Cases 1–7: `node:crypto` in-memory keys only; case 3 traps `globalThis.fetch` across check/preview/apply and records **0** calls; all roots/candidates are temp + synthetic. |
| residual G2/G3/G4 limits | Case 1 static checks + case 8 direct-engine unsigned install characterisation; see §6. |

## 5. Exact refusal codes observed

### 5.1 Source candidate at `POST /api/v1/updates/check` (24 cases, 24 exact codes)

| Scenario | Response code |
|---|---|
| No signature file (`unsigned`) | `update_signature_missing` |
| malformed `manifest.sig.json` | `update_signature_invalid` |
| wrong envelope schema | `update_signature_invalid` |
| wrong envelope `schemaVersion` | `update_signature_invalid` |
| wrong envelope algorithm | `update_signature_invalid` |
| envelope channel ≠ manifest channel | `update_signature_channel_mismatch` |
| manifest+envelope channel ≠ install channel | `channel_mismatch` |
| manifest wrong `schema` | `manifest_schema_invalid` |
| manifest wrong `schemaVersion` | `unsupported_schema_version` |
| signed subject version mismatch | `update_signature_manifest_mismatch` |
| manifest notes edited after signing | `update_signature_manifest_mismatch` |
| manifest version edited after signing | `update_signature_manifest_mismatch` |
| envelope subject `manifestSha256` tampered | `update_signature_manifest_mismatch` |
| envelope subject `artifactsDigest` tampered | `update_signature_artifact_mismatch` |
| manifest artifact target (metadata) edited, manifest digest fixed, artifacts digest left stale | `update_signature_artifact_mismatch` |
| artifact bytes tampered (same length) | `artifact_sha256_mismatch` |
| artifact size tampered | `artifact_size_mismatch` |
| unknown keyId | `update_signature_unknown_signer` |
| impersonated signer id | `update_signature_unknown_signer` |
| wrong team id | `update_signature_unknown_signer` |
| expired envelope | `update_signature_expired` |
| future `issuedAt` | `update_signature_not_yet_valid` |
| forged signature bytes | `update_signature_invalid` |
| short/non-64-byte signature | `update_signature_invalid` |

Every case: HTTP 200 JSON refusal, `ok:false`, `available:false`, whole update-root snapshot equal to before, `stagedCounts` all empty, version still 1.0.0.

### 5.2 Staged candidate at `POST /api/v1/updates/preview`

`artifact_sha256_mismatch` (artifact bytes) · `candidate_id_mismatch` (manifest notes/version edited, so the manifest digest no longer matches the candidate id) · `manifest_schema_invalid` · `update_signature_invalid` (envelope schema, schemaVersion, signature bytes) · `update_signature_channel_mismatch` · `update_signature_artifact_mismatch` (subject artifactsDigest) · `update_signature_manifest_mismatch` (subject version) · `update_signature_missing` (signature file removed) · `manifest_missing` (manifest removed) · `artifact_missing` (artifact removed).

Every case: HTTP 200 JSON refusal, `consent:null`, `autoInstall:false`, `blockers[0].gate === 'candidate'` and `blockers[0].code` equal to the code, no `pending-consent.json`, whole-root snapshot unchanged.

### 5.3 Staged candidate at `POST /api/v1/updates/apply` (after valid preview consent)

| Tamper | Response |
|---|---|
| staged artifact bytes | `candidate_integrity_failed` + `cause:artifact_sha256_mismatch` |
| staged manifest notes (digest/id) | `candidate_integrity_failed` + `cause:candidate_id_mismatch` |
| staged manifest schema | `candidate_integrity_failed` + `cause:manifest_schema_invalid` |
| staged envelope schema | `update_signature_invalid` (no integrity remap) |
| staged envelope signature | `update_signature_invalid` |
| staged signature file removed | `update_signature_missing` |
| signature expired on the injected clock | `update_signature_expired` |

Every case: HTTP 200 JSON refusal, `autoInstall:false`, the entire update root (including `pending-consent.json`/token and audit) unchanged, 0 backups, version unchanged. After restoring pristine staged bytes the **same** consent token applies successfully — proving the refusals were read-only and did not consume the consent.

## 6. Findings and residual W378 status

### 6.1 New findings from this validation

**None.** No new correctness/security defect was found inside the SW-484 route gate. No source change is requested by this task. The observations below are documented design bindings, not new findings:

- Artifact content/size checks run before the envelope verify, so a changed artifact yields the engine-compatible `artifact_sha256_mismatch` (or `artifact_size_mismatch`) at check; envelope/signature metadata tamper yields the `update_signature_*` code. Both refuse before any update-root write.
- `update_signature_unknown_signer` is the exact code for a signer-id or team-id mismatch against the trusted key binding (not only for an unknown keyId), as documented by SW-484.
- A valid Ed25519 signature only proves possession of the injected key. There is no certificate, identity document, revocation, timestamp authority or transparency proof; this is the G3 residual.
- `verifyApply` defers to the engine (`ok:true, skipped:true`) when no readable pending consent exists or the supplied candidate id differs; the engine still validates the consent schema/token/expiry, and this validation's apply refusals used real engine-issued pending consent. Read-only review found no path where this skips the signature check for a consented staged candidate.

### 6.2 Residual limits after this validation (unchanged, open)

| Id | Status | Confirmed by | What remains |
|---|---|---|---|
| **W378-G2** High | **MITIGATED at the owner `/api/v1/updates/*` routes; NOT fully closed** | Cases 2–7 confirm route fail-closed behavior; **case 8 confirms the direct engine path still applies an unsigned candidate** in a temp root; case 1 confirms `scripts/shall-updates.mjs` has no `verifyUpdateSignatureEnvelope` and the test verifies only that the detached envelope is copied. | Production trust provisioning is not done (no key in repo; runtime denies all updates until `updateSigningTrust` is injected externally). No Apple codesign/notary/Gatekeeper or Windows Authenticode verification. The CLI/direct `scripts/shall-updates.mjs` API and other installers remain **not signature-gated**. `releaseProvenance` is not consulted by the gate. |
| **W378-G3** Medium | **PARTIAL at the gate; releaseProvenance/model still OPEN** | Case 1: `releaseProvenance.js` still has no `teamIdentifier`; gate pins signer/team only via the injected registry. | No certificate chain/codesign identity/Authenticode; trusted key ids/team ids are only as trustworthy as the caller-injected registry; `releaseProvenance` still models signing as booleans. |
| **W378-G4** Medium | **OPEN — unchanged** | Case 1: runtime health identity still hardcodes version `0.1.0`; `RELEASE_CHANNELS` in `releaseProvenance.js` is still only `stable`/`development` (no beta); gate/model has no runtime build/commit observation. | No observed runtime build/commit/artifact observation; a same-version rebuilt binary is indistinguishable; `releaseProvenance` channel model lacks beta. |

## 7. Verification runs (final, 2026-12-23 GST)

| Run | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p012-update-signing-gate-validation.test.js` | **8 tests, 8 pass, 0 fail, 0 skipped** (exit 0) |
| new suite + SW-484 suite (`v7-p012-update-signing-provenance-gate.test.js`) | **15 tests, 15 pass, 0 fail, 0 skipped** (exit 0) |
| `cd apps/local-runtime && node --test test/*.test.js` | **2487 tests, 2406 pass, 8 fail, 73 skipped, 0 cancelled**, exit 1 — the 8 failures are the pre-existing help-inventory/fingerprint-evidence/branch-guard groups listed below; the new 8 tests pass inside the full run. |
| `cd packages/shall-product && node --test test/*.test.js` | **1463 tests, 1463 pass, 0 fail, 0 skipped**, exit 0. |
| root `npm test` | **26 workspace summaries, 4610 tests, 4527 pass, 8 fail, 75 skipped, 0 cancelled**, exit 1 — the same 8 failures, no new failure from this validation. |
| `npm run secret-scan` | **passed: 1968 tracked text files, 0 findings**, exit 0 (run after staging all three new files; a first run flagged a literal PEM header in the new test's negative assertion, fixed by building that header at runtime). |

**The 8 full-suite failures are pre-existing at base a823ff34 (all source test files are byte-identical to base; this task only adds three new files and none of the failing tests references them):**

1–2. `v10-help-new-ui-anchors-audit.test.js` — SW-487 help anchor counts are stale by one (`expanded hook specs 261 !== 260`, inventory `260 !== 261`), recorded in the w487 merge message at base.
3. `v10-r01-real-source-manifest.test.js` — evidence requires branch `main`; this is a worker branch (environmental branch guard).
4–5. `v10-r05-additional-fault-evidence.test.js`, `v10-r05-watchdog-quota-validation.test.js` — recorded `app.js` fingerprint bytes 997382 vs current 998704 (unchanged from base; stale since w484 app.js merge).
6–8. `v10-r05-evidence-chain-validation.test.js` — stale w417/w471 fingerprint chain after earlier app.js/test evidence changes.

These are evidence-maintenance/branch-fixture failures outside this validation's scope; this task did not regenerate shared fingerprint evidence because its file scope is only the three new files. They are **not a pass** and not a GO.

## 8. Limits of this validation

- Synthetic in-memory Ed25519 keys only (two keypairs per process); no production key, no X.509 certificate, no real release was signed. No real download/network/installer/`.app` bundle; the owner loopback IdP is the only HTTP hop and check/preview/apply fetch count is 0.
- One temp runtime per case, single process, fixed/injected clock; no concurrency/TOCTOU/race stress, fuzzing, or adversarial filesystem mutation during verification was attempted. The gate is read-only by construction (import allowlist) but the snapshot comparison is not a race proof.
- The update root is a synthetic `initializeInstall` root with synthetic owner data; no real owner data or production install root was touched.
- Full-suite results include pre-existing failures at this base unrelated to this change (see evidence JSON); they are not a GO. Opt-in live E2E suites remain skipped, not a pass.
- This task validates the SW-484 gate, not a production signing key lifecycle, release pipeline, codesign/notarization or installer trust chain.
