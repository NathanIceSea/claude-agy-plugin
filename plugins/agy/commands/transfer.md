---
description: Hand the current work over to agy (Google Antigravity) so you can continue it in an agy session
argument-hint: "[--source <session.jsonl>] [--model <m>] [anything the handoff should stress]"
allowed-tools: Bash(node:*), Write
---

Start an agy conversation that picks up the current work. agy cannot import a Claude Code
session, so it gets a handoff brief plus a copy of this session's transcript to consult.

Raw arguments:

$ARGUMENTS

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

- Get a fresh input file path:
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- Write to that path: the leading `--flags` from the raw arguments (if any) on the first line, a blank line, then the brief.
- Run it, with a Bash timeout of 600000 ms:
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" transfer --input "<path>"`
- Show the output as it is. It ends with the `agy --conversation …` command the user runs in a terminal to continue.

The transcript copy is sent to Google when agy reads it; say so if the session touched anything confidential.
