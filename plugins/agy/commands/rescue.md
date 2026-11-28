---
description: Delegate a task to agy (Google Antigravity); it edits files in this workspace (write level by default)
argument-hint: "[--read|--auto] [--model <m>] [--effort <e>] [--resume [id]] [--background] <task>"
allowed-tools: Bash(node:*), Bash(git:*), Write
---

Delegate work to agy. At the default write level agy edits files inside this workspace
and runs commands in its sandbox; it cannot commit, push or touch anything outside the
workspace. `--auto` hands approval to agy's own safety checks (wider: it may write outside
the workspace and use MCP tools). `--read` asks for advice only.

Raw arguments:

$ARGUMENTS

Steps:

- If the arguments hold no task, ask the user what agy should do before going on.
- If there are uncommitted changes, mention that agy's edits will mix with them, so the user can commit or stash first.
- Get a fresh input file path:
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- Write the raw arguments above to that path exactly as given, flags included.
- Run it, with a Bash timeout of 600000 ms:
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" rescue --input "<path>"`
- Show agy's report to the user as it is, attributed to agy.
- Then check the actual changes with `git status` and `git diff`, and tell the user what agy changed and anything that looks wrong. Do not commit unless the user asks.

Never add `--auto` yourself; only the user chooses it.
