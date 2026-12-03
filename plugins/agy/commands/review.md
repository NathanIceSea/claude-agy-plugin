---
description: Have agy (Google Antigravity) review your uncommitted changes, or a branch with --base (read-only only)
argument-hint: "[--base <ref>] [--model <m>] [--effort <e>] [--resume [id]] [--detach] [--allow-sensitive] [focus]"
allowed-tools: Bash(node:*), Write
---

agy reviews the local change: uncommitted work by default (staged, unstaged and untracked files), or the committed changes since `--base <ref>`. This command runs at the read level only (`--write` and `--auto` are rejected). When agy's sandbox is available, agy inspects the repository with read-only git commands itself without touching the git index; without a sandbox, the plugin collects a bounded diff while skipping secret files.

Raw arguments:

$ARGUMENTS

Steps:

- Get a fresh input file path: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- Write the raw arguments above to that path exactly as given (it may be empty).
- Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" review --input "<path>"`:
  - without `--detach`, as a Bash background task (`run_in_background`) with no timeout; Claude Code reports when it ends, then read its output;
  - with `--detach`, in the foreground: it returns a job id at once. Show the job id and the `/agy:status` and `/agy:result` commands to retrieve the review later.
- Otherwise show the review to the user as it is, attributed to agy. Do not fix anything in this command; the user decides which findings to act on.
