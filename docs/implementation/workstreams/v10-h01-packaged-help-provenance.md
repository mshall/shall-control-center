# V10 H01/H08 — runtime help packaged-status provenance (SW-380)

> **Status:** BUILT · FIXTURE_TESTED · TEMP_PACKAGE_VERIFIED — `helpRuntime` now derives `packaged`/`offlinePackaged` from a module-relative `help/help-package.json` that verifies against the loaded source and rebuilt bundle; the repo checkout, corrupt metadata and digest mismatches stay `false` with a reason. **Not merged, not independently reviewed, not H01/H08 completion.**
>
> **Branch:** `swarm/v10-h01-packaged-help-provenance` · **Worktree:** `.worktrees/worker-380-help-packaged-status` · **Base:** `dfd9401`
> **Task:** SW-380 / H01 / H08 · **Timeline tree:** `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · **Worker:** `w380-help-packaged-status`

**Read for this slice:** `docs/implementation/workstreams/v10-h01-help-package.md` (SW-336 packaging handoff), `docs/implementation/workstreams/v10-h01-help-runtime.md` (SW-324 runtime), `scripts/build-help-bundle.mjs`, `apps/local-runtime/src/helpRuntime.js`, and the existing `v10-h01-help-runtime.test.js` / `v10-help-package.test.js` / `v64-package.test.js` tests.

---

## 1. Scope files

| File | Change |
|---|---|
| `apps/local-runtime/src/helpRuntime.js` | **MODIFIED** — load the source as raw bytes, compute packaging provenance once per cached load, replace the hard-coded `offlinePackaged:false`/`packaged:false` with the verified provenance result, expose the `packaging` provenance object in meta + status, and make `source.origin` honest in packaged mode. |
| `apps/local-runtime/src/helpPackagedProvenance.js` | **NEW** — pure-ish (two fixed module-relative reads, no request input) verifier for `help/help-package.json` against the loaded source/bundle. Also exports the default metadata path (`DEFAULT_HELP_PACKAGE_METADATA_PATH`). |
| `apps/local-runtime/test/v10-h01-packaged-help-provenance.test.js` | **NEW** — 6 tests: repo checkout false + request-path ignored; builder-produced temp payload true; schema/source/bundle/descriptor tamper + missing/corrupt cases false with reasons; cross-root metadata rejection; provenance caching; HTTP path/flag fields cannot flip either direction. |
| `docs/implementation/workstreams/v10-h01-packaged-help-provenance.md` | **NEW** — this handoff. |

**Not edited:** `app.js`, `v3-client.js`, `docs/help/**`, `scripts/**`, the existing `v10-h01-help-runtime.test.js` / `v10-help-package.test.js` / `v64-package.test.js` files, any packaging script, migrations, package-lock. No source content, review status or UI copy changed.

> **Note:** the SW-336 `help/help-package.json` ships a `limits[]` string (and `scripts/v64-package-helpers.mjs` writes a manifest limit) that still says the w324 runtime reports `offlinePackaged=false`/`packaged=false`. That text is now historical and stale; it lives in scripts outside this slice's scope and the runtime never reads `metadata.limits` for any decision. Follow-up outside this slice: refresh those limit strings.

---

## 2. What changed

### 2.1 Detection is module-relative, never request-derived

`helpRuntime` computes the default metadata path from its own module URL:

```
path.resolve(MODULE_DIR, '../../../help/help-package.json')
```

- Repo checkout (`apps/local-runtime/src/helpRuntime.js`): `<repo>/help/help-package.json` — does not exist → false.
- macOS package: `<App>.app/Contents/Resources/runtime/help/help-package.json` — the SW-336 payload.
- Windows package: `<staging>/app/help/help-package.json` — the same runtime-root layout (not executed in this slice).

`createHelpRuntime` accepts `packageMetadataPath` as an explicit test seam, exactly like the existing `sourcePath` seam. `createApp` does not pass it and no HTTP query/body/header feeds it; tests assert that request fields named `sourcePath`, `packageMetadataPath`, `helpSourcePath`, `metadataPath` and `packaged`/`offlinePackaged` change nothing (both false in the repo, and the same result for a verified temp payload).

### 2.2 Verification performed at load (cached with the loaded runtime)

`inspectHelpPackagingProvenance({ metadataPath, sourcePath, sourceBytes, source, bundle })` reads only the fixed metadata path and the fixed on-disk bundle path under the metadata's runtime root. It returns `packaged:true`/`verified:true` (and `reason:'verified'`, `problems:[]`) only when **all** of these hold:

1. `help/help-package.json` exists, is readable, parses as a JSON object, has `schema === 'shall.help.package.v1'` and `version === '1.0.0'`.
2. The loaded source file is adjacent to the metadata's runtime root (`path.resolve(sourcePath) === <metadata root>/docs/help/shall-help.v1.json`), and the metadata names the fixed layout paths (`docs/help/shall-help.v1.json`, `help/help-bundle.json`).
3. Metadata `source` matches the loaded source: `schema`, `version`, `bytes` (actual file byte count), `sha256` (actual raw file SHA-256), and `sourceHash` (recomputed `helpSourceHash(source)`; also matches the loaded bundle's `manifest.sourceHash`).
4. Metadata `bundle` matches the loaded/rebuilt bundle: `schema`, `version`, and `exportDigest === bundle.manifest.exportDigest`.
5. The on-disk `help/help-bundle.json` exists, has the metadata `bytes`/`sha256`, parses, and its `schema`, `version`, `manifest.exportDigest`, `manifest.sourceHash` equal the loaded bundle's.
6. Metadata `files` has exactly one `role:'source'` descriptor and one `role:'bundle'` descriptor, and each descriptor's `path`/`bytes`/`sha256` equals the corresponding metadata block.

The runtime was already validating the rebuilt bundle via `validateHelpBundle(bundle, { source })` and building the index; a source that fails that remains a structured 503 and never reports packaged. Any provenance read/parse/mismatch problem keeps the source API available (if the source itself is valid) and only reports `packaged:false` / `offlinePackaged:false`.

What this deliberately does **not** do: it does not re-run SW-336's full static-site/counts/review verifier, and it never reads `metadata.review`, `metadata.validation`, `metadata.counts`, `metadata.assets` or `metadata.limits` for status. Review/coverage/release claims always come from the loaded source + validated bundle. SW-336's packaging flow still performs its full `verifyHelpPayloadDirectory` / `verifyHelpPayloadFiles` checks before the package is sealed.

### 2.3 Response contract (meta + status)

Top-level `offlinePackaged` and `packaged` are now both equal to `packaging.packaged === true` (the existing fields are unchanged in name and type). Every `metaOf()` consumer (`/api/v1/help`, `/bundle`, `/search`, `/article`, `/manifest`, `/assets`) and `/api/v1/help/status` carry the same `packaging` object (fresh copy of `problems` per response):

```json
{
  "packaged": true,
  "offlinePackaged": true,
  "packaging": {
    "schema": "shall.help.runtime.packaging.v1",
    "packaged": true,
    "verified": true,
    "reason": "verified",
    "metadataPath": "help/help-package.json",
    "metadataFound": true,
    "metadataSchema": "shall.help.package.v1",
    "metadataVersion": "1.0.0",
    "metadataSha256": "<sha256 of help-package.json bytes>",
    "sourcePath": "docs/help/shall-help.v1.json",
    "sourceSha256": "<sha256 of source bytes>",
    "sourceHash": "<semantic helpSourceHash>",
    "sourceVersion": "1.3.0",
    "bundlePath": "help/help-bundle.json",
    "bundleSha256": "<sha256 of bundle bytes>",
    "bundleExportDigest": "<bundle.manifest.exportDigest>",
    "bundleVersion": "1.0.0",
    "problems": []
  }
}
```

`source.origin` is `module-relative-repo-file` in a checkout or unverified layout and `module-relative-packaged-file` only after verification; `source.relativePath` is unchanged. No absolute filesystem paths are added to responses (test asserts the temp root does not appear in status JSON).

False results keep the same shape with `packaging.packaged:false`, `packaging.verified:false`, `reason` equal to the first problem code, and all applicable `problems` codes. Primary reason codes:

| Group | Codes |
|---|---|
| Metadata presence/parse | `metadata-missing`, `metadata-unreadable`, `metadata-invalid-json`, `metadata-invalid`, `metadata-schema-mismatch`, `metadata-version-mismatch` |
| Source | `source-path-not-adjacent-to-metadata`, `source-path-mismatch`, `source-schema-mismatch`, `source-version-mismatch`, `source-bytes-mismatch`, `source-sha256-mismatch`, `source-hash-mismatch`, `bundle-source-hash-mismatch` |
| Bundle metadata / file | `bundle-path-mismatch`, `bundle-schema-mismatch`, `bundle-version-mismatch`, `bundle-digest-mismatch`, `bundle-file-missing`, `bundle-file-unreadable`, `bundle-bytes-mismatch`, `bundle-sha256-mismatch`, `bundle-file-invalid-json`, `bundle-file-invalid`, `bundle-file-schema-mismatch`, `bundle-file-version-mismatch`, `bundle-file-digest-mismatch`, `bundle-file-source-hash-mismatch` |
| Descriptors | `metadata-files-missing`, `source-descriptor-missing`, `source-descriptor-mismatch`, `bundle-descriptor-missing`, `bundle-descriptor-mismatch` |

The verifier is defensive: an unexpected exception is caught in `helpRuntime` and becomes `packaging.reason:'provenance-check-failed'` with flags false, never a help outage or a packaged claim.

### 2.4 Caching / honesty preserved

- Provenance is computed inside the existing lazy, per-runtime cached `load()` and stored in the cached state next to `source`/`bundle`/`validation`/`index`; `loadCount` semantics are unchanged. A metadata edit after load is not observed until a new runtime (process restart), same as source edits.
- The verified temp macOS Development app reported the **same** honesty fields as the repo baseline: `reviewed:false`, `pendingReview:18`, `pendingReviewArticles:23`, `coverageStatus:'red'`, `coverageOk:false`, `releaseReady:false`, `validation.ok:true`, `validation.warnings:20`. `packaged:true` never implies reviewed/release-ready.
- **Integrity, not authenticity:** metadata + payload are on the same filesystem and are not signed. A local writer who can rewrite both source and metadata can make them agree; these booleans are not a signature, review evidence, or release certification. SHA-256 values are build-written integrity checks, matching SW-336's stated limit.

---

## 3. Verification run

| Check | Command | Result |
|---|---|---|
| New provenance tests | `node --test apps/local-runtime/test/v10-h01-packaged-help-provenance.test.js` | **6/6 pass** |
| Help runtime + packaging + new tests | `node --test apps/local-runtime/test/v10-h01-help-runtime.test.js apps/local-runtime/test/v10-help-package.test.js apps/local-runtime/test/v10-h01-packaged-help-provenance.test.js` | **20/20 pass** |
| Other V10 help workstream tests (static, re-audit, a11y, benchmarks, coverage, hooks, UI wire) | `node --test apps/local-runtime/test/v10-h01-help-static-browser.test.js apps/local-runtime/test/v10-h03-help-reaudit.test.js apps/local-runtime/test/v10-h04-helpcenter-a11y.test.js apps/local-runtime/test/v10-h07-help-benchmark.test.js apps/local-runtime/test/v10-h07-help-runtime-benchmark.test.js apps/local-runtime/test/v10-h08-help-coverage-ci.test.js apps/local-runtime/test/v10-h08-help-ui-inventory.test.js apps/local-runtime/test/v10-help-hooks-expansion.test.js apps/local-runtime/test/v10-help-hooks-remaining.test.js apps/local-runtime/test/v10-help-ui-wire.test.js` | **45 pass, 0 fail, 8 opt-in skipped** (53 tests) |
| Full local-runtime suite | `node --test apps/local-runtime/test/*.test.js` | **1685 pass, 0 fail, 57 skipped (1742 tests)**; includes the existing `v64-package.test.js` Development app + DMG build/test (pass, 65.7 s) |
| Secret scan | `node scripts/secret-scan.mjs` | **passed** — 1658 tracked text files, 0 findings (current tree only) |

### 3.1 Actual temp macOS Development package (built by the SW-336 packaging flow)

Built fresh from this worktree with the real packaging script (temp output, removed after evidence capture):

```
bash scripts/package-macos-dmg.sh --channel development \
  --output /tmp/shall-w380-dev-package --port 57533 \
  --node /usr/local/bin/node --no-dmg
```

Result: exit 0, `Shall Control Center Dev.app` assembled at the temp output, manifest written + validated, static help pages 2, help source **v1.3.0**. `node scripts/build-help-bundle.mjs --verify "<app>/Contents/Resources/runtime"` returned `ok:true`, `problems:[]`.

Running the packaged runtime (bundled `Contents/Helpers/node`) and then the packaged `createApp` via `app.request('http://localhost/api/v1/help/status')`:

| Field | Value |
|---|---|
| HTTP status / `available` | **200** / `true` |
| `packaged` / `offlinePackaged` | **true / true** |
| `packaging.reason` / `problems` | **`verified`** / `[]` |
| `packaging.metadataFound` / `metadataSchema` / `metadataVersion` | `true` / `shall.help.package.v1` / `1.0.0` |
| `packaging.metadataSha256` | `52a4f8c40f479c2be8205d0e3213c9ac9d0665e57859b7f92bbf4450f6c70212` |
| `sourceVersion` / `sourceSha256` | `1.3.0` / `18287b969f140cf4aa426fcf9d1a90c29ecb5bc9306dc89612c4a7f48d2a3753` |
| `sourceHash` | `d34987c250001d068794a1ef3af568a8040a44dd3aef5e73fef81d9e1c330112` |
| `packaging.bundleSha256` | `cd8e8df246fa6890970d488915ad203c8635c2671a8f21d691c3527d9866563a` |
| `packaging.bundleExportDigest` / `bundle.exportDigest` | `9132ea53cb2871ee48c82f5d9ebe759476437f7b83093eb6cadac1afe0a06aaa` |
| `source.origin` | `module-relative-packaged-file` |
| Honesty fields | `reviewed:false`, `pendingReview:18`, `coverageStatus:'red'`, `coverageOk:false`, `releaseReady:false`, `validation.ok:true`, `validation.warnings:20` |
| Search meta (`/api/v1/help/search?q=backup&locale=en`) | `200`, `meta.packaged:true`, `meta.offlinePackaged:true` |

The temp `.app` was a Development, ad-hoc-signed staging build without a DMG (`--no-dmg`); it was removed after this evidence. It proves the payload directory layout works in a real packaged runtime; it is not a GUI, installer, notarization or Windows-execution claim. The full local-runtime suite also ran the existing `v64-package.test.js` Development app + DMG build/start/stop test (pass); that test does not assert the new packaged flags — the `--no-dmg` temp build above did.

---

## 4. Limits / not claimed

- **Not merged**; only the Lead integrates. Not independently reviewed.
- **H01/H08 not complete:** Help Center UI/menu/shortcut and packaged UI-link validation, independent critical-article review, benchmark review, clean-install/upgrade qualification and R01–R08 claims remain outside this slice.
- **Repo checkout stays not packaged.** `help/help-package.json` is absent there, so every repo/fixture runtime reports `packaged:false`/`offlinePackaged:false` with `reason:'metadata-missing'`; all previous w324/w336/benchmark tests that assert false in a checkout remain correct.
- **No static-site validation at runtime.** The runtime verifies the metadata source/bundle descriptors and the on-disk bundle; the SW-336 packaging step remains the only full static/counts/review verification of the payload directory. Runtime flags mean "the loaded source + rebuilt bundle match packaged metadata", not "the whole static site was re-verified at runtime".
- **No authenticity/signature:** same-filesystem SHA-256 consistency is not a cryptographic signature; local tampering of both source and metadata is outside this check. No release/review claim follows from `packaged:true`.
- **Metadata review/validation/counts/limits are not trusted** for status; only source/bundle fields are checked. Stale SW-336 `limits[]` text is noted above and left untouched because scripts are out of scope.
- **Windows runtime execution was not performed** (same platform limit as SW-336); the layout code is path-relative and the packaging flow writes the same runtime-root layout.
- No help content, source status, coverage, review status, releaseReadiness, UI copy, scripts, routes or packaging scripts were changed. Source remains unreviewed, coverage red, releaseReady false.

---

## 5. Next

- Lead reviews/integrates this branch after the read-only packaging slice.
- Optional follow-up (scripts, not this slice): update the stale SW-336 `limits[]` string that still says runtime `offlinePackaged`/`packaged` are hard-coded false; refresh `v10-h01-help-package.md` historical limitation text if desired.
- Optional integration evidence: run the existing `v64-package.test.js` Development app + DMG test and Windows staging tests on the integrated candidate.
- Then independent critical-article review + benchmark review (H07/H08), coverage green, Help Center UI/packaged offline qualification.
