---
description: Hand the current work over to agy (Google Antigravity) so you can continue it in an agy session (read-only first turn)
argument-hint: "[--detach] [--source <session.jsonl>] [--model <m>] [--effort <e>] [--timeout <s>] [--prompt <text>] [instruction]"
allowed-tools: Bash(node:*), Write
---

Start a new agy conversation that picks up the current work. agy cannot import a Claude Code session, so the first turn runs read-only (`--write`, `--auto` and `--resume` are rejected) with a handoff brief plus a copy of a Claude Code session transcript: `--source` if given, else this session's transcript as Claude Code reported it to the plugin's SessionStart hook. Without either, the handoff relies on the brief alone and says so. agy is told that the read-only level covers only this first reply; when the user continues in a terminal, their own agy settings apply.

Raw arguments:

$ARGUMENTS

The handoff brief and any copied session transcript are stored in the plugin's job directory and sent to Google when agy reads them. If the session touched confidential material, confirm with the user before running.

Without `--prompt`, write the handoff brief from the current conversation. Include the goal, current state, verification, decisions and reasons, constraints, preferences, next steps, open questions, key files and commands. Use any instruction to decide the emphasis. With `--prompt`, the supplied text is the handoff brief.

Steps:

- Get a fresh input file path: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- If the raw arguments contain the `--prompt` option, write the raw arguments to the file exactly as given. The runtime checks options before `--prompt` and takes everything after it as the literal prompt. Preserve the prompt's wording and line breaks.
- Otherwise, keep the leading options and their values exactly as given. Treat the following text as instructions to Claude. Write the options, then `--prompt` on its own line, then the prompt you construct in the user's language.
- Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" transfer --input "<path>"`:
  - without `--detach`, as a Bash background task (`run_in_background`) with no timeout; Claude Code reports when it ends, then show its output as it is;
  - with `--detach`, in the foreground: it returns a job id at once. Show the job id and the `/agy:status` and `/agy:result` commands; the result is the handoff.
- The handoff ends with the `agy --conversation …` command the user runs in a terminal to continue. The plugin does not track or clean up handoff conversations.

Never add `--write`, `--auto` or `--allow-unprotected-git` yourself. Only the user chooses them.
