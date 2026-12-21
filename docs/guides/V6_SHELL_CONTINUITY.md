# V6 primary-tab continuity

**Implemented (CP-104):**

- Draft key is per project + conversation + primary tab:
  `shall.v3.draft.<projectId>.<conversationId|new>.<chat|code|game>`.
  Switching primary tabs saves the current text under the old tab immediately and
  restores the target tab's own draft; typing is debounced-saved; send clears only
  the active tab's key.
- Selected primary tab is persisted in `shall.v3.primaryTab` and restored as the
  initial view on reload when no hash is present.
- Selected conversation is remembered per project
  (`shall.v3.conversation.<projectId>`) and restored on reload/project switch after
  validating it still exists in the conversation list; new chat/archive/delete
  clear it.
- Chat state, waiting prompt/message and Code active-work list are loaded from the
  authoritative runtime after each view switch. Existing scheduler/run continuity
  is unchanged.

**Browser QA evidence** `reports/evidence/v6-shell-continuity-qa-2026-12-21.json`:
created a real Manual waiting prompt, filled distinct Chat/Code/Game drafts, switched
tabs — each restored its own draft; Code showed the active waiting prompt; Chat
retained the waiting message; reloaded while Game Studio was selected — tab + game
draft persisted; switching to Chat restored the same conversation/message and Chat
draft; three draft keys present; proposal still pending; zero console errors.
Screenshot `reports/screenshots/v6-continuity-code-active.png`.

**Limits:** QA used a waiting Manual prompt (no local model installed) rather than
a live long-running model turn; per-tab scroll coordinates and unsent attachments
are session-only, and contextual sub-navigation inside Code/Game is not persisted.
