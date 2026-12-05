---
description: Have agy (Google Antigravity) review your uncommitted changes, or a branch with --base (read-only only)
argument-hint: "[--base <ref>] [--model <m>] [--effort <e>] [--resume [id]] [--detach] [--prompt <text>] [instruction]"
allowed-tools: Bash(node:*), Write
---

agy reviews the local change: uncommitted work by default (staged, unstaged and untracked files), or the committed changes since `--base <ref>`. This command runs at the read level only (`--write` and `--auto` are rejected). When agy's sandbox is available, agy inspects the repository with read-only git commands itself without touching the git index; without a sandbox, the plugin collects a bounded diff while skipping secret files.

Raw arguments:

$ARGUMENTS

Without `--prompt`, turn any instruction into review focus for agy. When the user gives no instruction, run the review without a focus.

With `--resume`, write only the follow-up: what changed or what agy should do next. The value, when supplied, is a full UUID or a unique 6 to 8 digit hexadecimal short id from the conversation ledger. External conversations require their full UUID.

Steps:

- Get a fresh input file path: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- If the raw arguments contain the `--prompt` option, write the raw arguments to the file exactly as given. The runtime checks options before `--prompt` and takes everything after it as the literal prompt. Preserve the prompt's wording and line breaks.
- Otherwise, keep the leading options and their values exactly as given. Treat the following text as instructions to Claude. Write the options, then `--prompt` on its own line, then the prompt you construct in the user's language. When the review has no focus, write just the options.
- Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" review --input "<path>"`:
  - without `--detach`, as a Bash background task (`run_in_background`) with no timeout; Claude Code reports when it ends, then read its output;
  - with `--detach`, in the foreground: it returns a job id at once. Show the job id and the `/agy:status` and `/agy:result` commands to retrieve the review later.
- For an attached run, show the review to the user as it is, attributed to agy. Do not fix anything in this command; the user decides which findings to act on.

Never add `--write`, `--auto` or `--allow-unprotected-git` yourself. Only the user chooses them.
