---
description: Delete the agy conversations this plugin created (older than 7 days by default)
argument-hint: "[--older-than <7d|12h|2w>] [--all]"
allowed-tools: Bash(node:*), AskUserQuestion
---

Every agy run is saved as a conversation in agy's own history (about half a megabyte
each). This removes the ones created by this plugin. Handoff conversations from
`/agy:transfer` are kept unless `--all` is given.

Raw arguments: $ARGUMENTS

- Preview first:
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" cleanup $ARGUMENTS --dry-run`
- If anything matches, use AskUserQuestion to confirm: say how many conversations will be
  permanently deleted from agy's history and that this cannot be undone.
- Only after the user confirms, run:
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" cleanup $ARGUMENTS`
