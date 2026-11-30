---
description: Ask agy (Google Antigravity) a question and return its answer (read-only by default)
argument-hint: "[--write|--auto] [--model <m>] [--effort <e>] [--resume [id]] [--background] <question>"
allowed-tools: Bash(node:*), Write
---

Ask agy a one-shot question.

Raw arguments:

$ARGUMENTS

Steps:

- If the arguments hold no question, ask the user what to ask agy before going on.
- Get a fresh input file path: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- Write the raw arguments above to that path exactly as given, flags included. Do not rephrase them.
- Run it, with a Bash timeout of 600000 ms: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" ask --input "<path>"`
- If `--background` was used and a job id was returned, show the job id and the `/agy:status` and `/agy:result` commands.
- Otherwise show the output to the user as it is, attributed to agy. It is a second opinion: do not act on it unless the user asks.

Never add `--write`, `--auto` or `--allow-unprotected-git` yourself; only the user chooses them.
