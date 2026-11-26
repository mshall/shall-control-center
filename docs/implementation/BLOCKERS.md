# Blockers

| ID | Blocker | Impact | Status | Workaround in use |
|---|---|---|---|---|
| BLK-001 | Homebrew not installed (requires admin elevation — needs explicit user approval per spec §138) | Cannot `brew install` gh/ollama/etc. | Open | User-space installs (tarballs, npm/pip user installs, official scripts) — no admin needed |
| BLK-002 | gh CLI not on PATH | GitHub repo automation | Mitigated | SSH git ops verified; user-space gh binary install planned |
| BLK-003 | Coding-agent CLIs (claude, codex, cursor, kimi, opencode) not on PATH; desktop apps present | Phase 4/8 provider adapters can't be live-verified yet | Partially resolved 2026-11-26 (2nd update) | ✅ Installed user-space: claude 2.1.332, codex 0.172.0, opencode 1.19.6. ✅ **codex fully verified: ChatGPT subscription login + unattended exec probe passed** (`codex exec` → READY, 6023 tokens) — eligible category B, recorded in `providers` table. ⚠️ **claude login incomplete**: `claude auth status` → loggedIn:false, live probe → "Not logged in · Please run /login" — the browser flow did not finish; rerun `claude auth login`. ⬜ Remaining: cursor-agent, kimi CLI installs |
| BLK-004 | Ollama / MLX / OpenCode not installed | Phase 7 local inference | Open (Phase 7) | Official user-space installers; storage (396 GiB) sufficient |
| BLK-005 | Formal provider privacy verification | Deferred by owner (spec §133: "User Authorized — Formal Verification Pending") | Recorded | Not a bootstrap blocker; registry tracks status |

No blocker currently stops Phase 1–4 work.
