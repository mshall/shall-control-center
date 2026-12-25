# Vanthor actual runtime deployment evidence — 2026-12-25

Evidence from the founder's running macOS application, not a browser mock.

- **Running build:** Vanthor Dev 0.1.0 (301), commit `4d19bb5fd5bcc09d9dc60fdd61d87166cc8877d8`, bundle id `com.shall.controlcenter.dev`, installed Development bundle under `~/Applications` (stable technical filename preserved), loopback `127.0.0.1:3996`.
- **Screenshots:**
  - `running-vanthor-dev-code-4d19bb5f.png` — final running window (Code view, approved Collective/VANTHOR lockup, dark palette) captured while desktop unlocked.
  - `about-vanthor-dev-4d19bb5f-commit.png` — final About dialog showing Version 0.1.0 (301), full commit `4d19bb5f…`, short commit/build/channel/product/branch.
  - `running-dark-1a6c8272.png`, `running-light-1a6c8272.png` — earlier deployed Vanthor Dev runtime dark/light actual windows (commit `1a6c8272…`; same visual identity; About commit-line/deploy tooling added later).
  - `dock-icon-vanthor.png` — actual Dock strip with Vanthor Collective icon (technical build updated later; icon unchanged).
- **Provenance text:** `about-info-final-4d19bb5f.txt` from installed host `--about-info`.
- **Verification:** `/api/v1/health` returned `status:ok`, `app:"Vanthor Dev"`, `version:"0.1.0"`; `/` returned `<title>Vanthor Dev — Workspace</title>`; installed `package-info.json` `sourceCommit` matched `4d19bb5f…`.
- **Continuity:** previous data dir preserved; 0 active goals/work_items/prompt_runs/sessions before graceful stop; app/DB/Dock backups retained outside the repo; Stable bundle also updated to Vanthor 0.1.0 (301) commit `4d19bb5f` (not running); obsolete Chrome web-app wrapper archived non-destructively.
- **Deployment mechanism:** `scripts/deploy-macos-dev.sh` with matching local L4 verified log; rollback protected. Local L4 on source branch commit `7be08137`: 6011 tests / 5841 pass / 0 fail / 170 skip / 417129ms.
- **Limits:** ad-hoc signed only, not Developer ID/notarized; headless browser accessibility audit + actual visual screenshots do not replace human/screen-reader/native-device qualification. No release/L5/GO claimed.
