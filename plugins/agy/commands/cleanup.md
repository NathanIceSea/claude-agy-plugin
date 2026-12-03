---
description: Delete inactive agy conversations created by this plugin (no activity for 7 days by default)
argument-hint: "[--older-than <7d|12h|2w>] [--all]"
allowed-tools: Bash(node:*), Write, AskUserQuestion
---

Every agy conversation the plugin opens stays in agy's own history (a few hundred KB each) until it is deleted. This deletes tracked conversations created by this plugin whose last activity in agy is older than the threshold (7 days by default; `--all` removes the age limit). Handoff conversations from `/agy:transfer`, released conversations and external conversations are never tracked or deleted.

Raw arguments:

$ARGUMENTS

Steps (run each command in the foreground, not with `run_in_background`):

- Get a fresh input file path: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- Write the raw arguments above to that path exactly as given (it may be empty).
- Preview first (`--preview` rejects `--confirm`, so this step can never delete; it prints the exact list and a one-time confirmation token): `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" cleanup --preview --input "<path>"`
- If the preview lists conversations with a `--confirm <token>` command:
  - Use AskUserQuestion to confirm: say how many conversations will be permanently deleted from agy's history (mention any marked "continued outside the plugin", which can be kept with `/agy:conversations release <id>`) and that deletion cannot be undone.
  - Only after the user confirms, run with that exact token: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" cleanup --confirm <token>`
  - Never run `--confirm` without the user's explicit consent.
