---
description: Ask agy (Google Antigravity) a question and return its answer (read-only by default)
argument-hint: "[--write|--auto] [--model <m>] [--effort <e>] [--resume [id]] [--detach] [--prompt <text>] [instruction]"
allowed-tools: Bash(node:*), Write, AskUserQuestion
---

Ask agy a one-shot question.

Raw arguments:

$ARGUMENTS

Without `--prompt`, ask the user what to send if they provided no instruction. Write a self-contained question that gives agy the relevant paths, known facts and attempts from this conversation. Preserve the intent of a question that already stands on its own.

With `--resume`, write only the follow-up: what changed or what agy should do next. The value, when supplied, is a full UUID or a unique 6 to 8 digit hexadecimal short id from the conversation ledger. External conversations require their full UUID.

Steps:

- Get a fresh input file path: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- If the raw arguments contain the `--prompt` option, write the raw arguments to the file exactly as given. The runtime checks options before `--prompt` and takes everything after it as the literal prompt. Preserve the prompt's wording and line breaks.
- Otherwise, keep the leading options and their values exactly as given. Treat the following text as instructions to Claude. Write the options, then `--prompt` on its own line, then the prompt you construct in the user's language.
- Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" ask --input "<path>"`:
  - without `--detach`, as a Bash background task (`run_in_background`) with no timeout; Claude Code reports when it ends, then read its output;
  - with `--detach`, in the foreground: it returns a job id at once. Show the job id and the `/agy:status` and `/agy:result` commands.
- For an attached run, show the output to the user as it is, attributed to agy. It is a second opinion: do not act on it unless the user asks.

Never add `--write`, `--auto` or `--allow-unprotected-git` yourself. Only the user chooses them.
