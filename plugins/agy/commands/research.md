---
description: Have agy (Google Antigravity) research a question with web search and return a sourced answer
argument-hint: "[--write|--auto] [--model <m>] [--effort <e>] [--resume [id]] [--detach] [--prompt <text>] [instruction]"
allowed-tools: Bash(node:*), Write, AskUserQuestion
---

Have agy research a question.

Raw arguments:

$ARGUMENTS

Without `--prompt`, ask the user for a research question if they provided no instruction. Write the research question with the scope and constraints agreed in this conversation.

With `--resume`, write only the follow-up: what changed or what agy should do next. The value, when supplied, is a full UUID or a unique 6 to 8 digit hexadecimal short id from the conversation ledger. External conversations require their full UUID.

Steps:

- Get a fresh input file path: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- If the raw arguments contain the `--prompt` option, write the raw arguments to the file exactly as given. The runtime checks options before `--prompt` and takes everything after it as the literal prompt. Preserve the prompt's wording and line breaks.
- Otherwise, keep the leading options and their values exactly as given. Treat the following text as instructions to Claude. Write the options, then `--prompt` on its own line, then the prompt you construct in the user's language.
- Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" research --input "<path>"`:
  - without `--detach`, as a Bash background task (`run_in_background`) with no timeout; Claude Code reports when it ends, then read its output;
  - with `--detach`, in the foreground: it returns a job id at once. Show the job id and the `/agy:status` and `/agy:result` commands.
- For an attached run, show the output to the user as it is, attributed to agy. Treat its claims as leads: check the sources before relying on them.

Never add `--write`, `--auto` or `--allow-unprotected-git` yourself. Only the user chooses them.
