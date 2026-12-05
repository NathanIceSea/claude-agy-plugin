---
description: Get an independent plan from agy (Google Antigravity) for the current task, then compare it with yours
argument-hint: "[--write|--auto] [--model <m>] [--effort <e>] [--resume [id]] [--detach] [--prompt <text>] [instruction]"
allowed-tools: Bash(node:*), Write, Read, Glob, Grep
---

Ask agy for an independent plan for the task at hand, to catch blind spots.

Raw arguments:

$ARGUMENTS

Without `--prompt`, write a plan brief from the current conversation. Use any instruction to decide the emphasis. State the goal and why, context and relevant paths, hard constraints and their reasons, soft preferences, acceptance criteria, and open decisions. Keep your own plan, preferred approach and rejected options out of the brief so agy forms an independent plan.

With `--resume`, write only the follow-up: what changed or what agy should do next. The value, when supplied, is a full UUID or a unique 6 to 8 digit hexadecimal short id from the conversation ledger. External conversations require their full UUID.

Steps:

- Get a fresh input file path: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- If the raw arguments contain the `--prompt` option, write the raw arguments to the file exactly as given. The runtime checks options before `--prompt` and takes everything after it as the literal prompt. Preserve the prompt's wording and line breaks.
- Otherwise, keep the leading options and their values exactly as given. Treat the following text as instructions to Claude. Write the options, then `--prompt` on its own line, then the prompt you construct in the user's language.
- Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" plan --input "<path>"`:
  - without `--detach`, as a Bash background task (`run_in_background`) with no timeout; Claude Code reports when it ends, then read its output;
  - with `--detach`, in the foreground: it returns a job id at once. Show the job id and stop here; compare the plans only after retrieving the finished result with `/agy:result <id>`.
- For an attached run, show agy's plan to the user as it is, attributed to agy.
- If you have a plan of your own, compare the two after it: where they agree, where they differ and why, and what each one misses. Recommend, but leave the decision to the user.

Never add `--write`, `--auto` or `--allow-unprotected-git` yourself. Only the user chooses them.
