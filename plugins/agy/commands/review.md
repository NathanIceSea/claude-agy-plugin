---
description: Have agy (Google Antigravity) review your uncommitted changes, or a branch with --base (read-only)
argument-hint: "[--base <ref>] [--model <m>] [--effort <e>] [--background] [focus]"
allowed-tools: Bash(node:*), Write
---

agy reviews the local change: uncommitted work by default (staged, unstaged and
untracked files), or the committed changes since `--base <ref>`. The plugin collects the
diff itself without touching the git index.

Raw arguments:

$ARGUMENTS

Steps:

- Get a fresh input file path:
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- Write the raw arguments above to that path exactly as given (it may be empty).
- Run it, with a Bash timeout of 600000 ms:
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" review --input "<path>"`
- Show the review to the user as it is, attributed to agy. Do not fix anything in this command; the user decides which findings to act on.
