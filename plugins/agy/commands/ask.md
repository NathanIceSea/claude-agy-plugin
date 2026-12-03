---
description: Ask agy (Google Antigravity) a question and return its answer (read-only by default)
argument-hint: "[--write|--auto] [--model <m>] [--effort <e>] [--resume [id]] [--detach] <question>"
allowed-tools: Bash(node:*), Write
---

Ask agy a one-shot question.

Raw arguments:

$ARGUMENTS

Steps:

- If the arguments hold no question, ask the user what to ask agy before going on.
- Get a fresh input file path: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- Write the raw arguments above to that path exactly as given, flags included. Do not rephrase them.
- Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" ask --input "<path>"`:
  - without `--detach`, as a Bash background task (`run_in_background`) with no timeout; Claude Code reports when it ends, then read its output;
  - with `--detach`, in the foreground: it returns a job id at once. Show the job id and the `/agy:status` and `/agy:result` commands.
- Otherwise show the output to the user as it is, attributed to agy. It is a second opinion: do not act on it unless the user asks.

Never add `--write`, `--auto` or `--allow-unprotected-git` yourself; only the user chooses them.
