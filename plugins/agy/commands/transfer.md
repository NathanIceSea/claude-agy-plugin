---
description: Hand the current work over to agy (Google Antigravity) so you can continue it in an agy session (read-only first turn)
argument-hint: "[--foreground] [--source <session.jsonl>] [--model <m>] [--effort <e>] [--timeout <s>] [--allow-sensitive] [anything the handoff should stress]"
allowed-tools: Bash(node:*), Write
---

Start a new agy conversation that picks up the current work. agy cannot import a Claude Code session, so the first turn runs read-only (`--write`, `--auto` and `--resume` are rejected) with a handoff brief plus a copy of a Claude Code session transcript: `--source` if given, else this session's transcript (provided by the plugin's SessionStart hook), else this project's newest transcript when unambiguous. agy is told that the read-only level covers only this first reply; when the user continues in a terminal, their own agy settings apply. Reading a whole transcript can take a while, so the handoff runs in the background by default; `--foreground` waits for it instead (at most 9 minutes).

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
- Run it, with a Bash timeout of 600000 ms: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" transfer --input "<path>"`
- With `--foreground`, the output is the handoff itself; show it as it is.
- Otherwise it prints a background job id. Tell the user the job id, then wait for it with a Bash timeout of 600000 ms: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" status <id> --wait`. When it reports `done` or `failed`, run `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" result <id>` and show the output as it is. If it is still running, say so and that `/agy:result <id>` shows the handoff once it finishes.
- The handoff ends with the `agy --conversation …` command the user runs in a terminal to continue. The plugin does not track or clean up handoff conversations.
