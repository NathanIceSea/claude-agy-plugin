---
description: Hand the current work over to agy (Google Antigravity) so you can continue it in an agy session (read-only first turn)
argument-hint: "[--detach] [--source <session.jsonl>] [--model <m>] [--effort <e>] [--timeout <s>] [--allow-sensitive] [anything the handoff should stress]"
allowed-tools: Bash(node:*), Write
---

Start a new agy conversation that picks up the current work. agy cannot import a Claude Code session, so the first turn runs read-only (`--write`, `--auto` and `--resume` are rejected) with a handoff brief plus a copy of a Claude Code session transcript: `--source` if given, else this session's transcript as Claude Code reported it to the plugin's SessionStart hook. Without either, the handoff relies on the brief alone and says so. agy is told that the read-only level covers only this first reply; when the user continues in a terminal, their own agy settings apply.

Raw arguments:

$ARGUMENTS

Before running:

- Note that the handoff brief and the copied session transcript are stored in the plugin's job directory (`~/.agy-cc/jobs/`) and sent to Google when agy reads them. If this session touched anything confidential, warn the user and confirm before running.

Write a handoff brief for someone taking over mid-task:

- Goal: what the user is trying to achieve and why.
- Current state: what is done, what is in progress, what was verified and how.
- Decisions already made, with their reasons, and options that were rejected.
- Constraints and user preferences that must keep holding.
- Next steps and open questions.
- Key files and commands.
- Anything the user asked the handoff to stress (from the arguments).
- Write it in the user's language.

Then:

- Get a fresh input file path: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- Write to that path: the leading `--flags` from the raw arguments (if any) on the first line, a blank line, then the brief.
- Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" transfer --input "<path>"`:
  - without `--detach`, as a Bash background task (`run_in_background`) with no timeout; Claude Code reports when it ends, then show its output as it is;
  - with `--detach`, in the foreground: it returns a job id at once. Show the job id and the `/agy:status` and `/agy:result` commands; the result is the handoff.
- The handoff ends with the `agy --conversation …` command the user runs in a terminal to continue. The plugin does not track or clean up handoff conversations.
