---
description: Delegate a task to agy (Google Antigravity); it edits files in this workspace (write level by default)
argument-hint: "[--read|--auto] [--model <m>] [--effort <e>] [--resume [id]] [--detach] [--prompt <text>] [instruction]"
allowed-tools: Bash(node:*), Bash(git:*), Write, AskUserQuestion
---

Delegate work to agy. At the default write level agy edits files inside this workspace and runs commands in its sandbox; it cannot commit, push, write to `.git`, or touch anything outside the workspace. `--auto` hands approval to agy's own safety checks (wider: it allows MCP tools, leaves local git operations to agy's own sandbox and safety checks, and may write outside the workspace, while still blocking push and publishing commands). `--read` asks for advice only.

Raw arguments:

$ARGUMENTS

Without `--prompt`, ask for a task if the user provided no instruction. Write what to change, where, the acceptance criteria, how to verify the result, and relevant constraints. If there are uncommitted changes, mention that agy's edits will mix with them so the user can commit or stash first.

With `--resume`, write only the follow-up: what changed or what agy should do next. The value, when supplied, is a full UUID or a unique 6 to 8 digit hexadecimal short id from the conversation ledger. External conversations require their full UUID.

Steps:

- Get a fresh input file path: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- If the raw arguments contain the `--prompt` option, write the raw arguments to the file exactly as given. The runtime checks options before `--prompt` and takes everything after it as the literal prompt. Preserve the prompt's wording and line breaks.
- Otherwise, keep the leading options and their values exactly as given. Treat the following text as instructions to Claude. Write the options, then `--prompt` on its own line, then the prompt you construct in the user's language.
- Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" rescue --input "<path>"`:
  - without `--detach`, as a Bash background task (`run_in_background`) with no timeout; Claude Code reports when it ends, then read its output;
  - with `--detach`, in the foreground: it returns a job id at once. Show the job id and stop here; check `git --no-optional-locks status` and `git --no-optional-locks diff` only after the job finishes (`/agy:status <id>` and `/agy:result <id>`).
- If it stops with a `.git` write-protection warning, ask the user before continuing; if they agree, create a fresh input file with `new-input`, write `--allow-unprotected-git` before the original options and `--prompt`, then re-run.
- For an attached run, show agy's report to the user as it is, attributed to agy.
- Then check the actual changes with `git --no-optional-locks status` and `git --no-optional-locks diff`, and tell the user what agy changed and anything that looks wrong. Do not commit unless the user asks.

Never add `--write`, `--auto` or `--allow-unprotected-git` yourself. Only the user chooses them.
