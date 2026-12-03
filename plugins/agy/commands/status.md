---
description: Show agy jobs in this workspace, or one job's progress (add --wait to wait for it)
argument-hint: "[job-id] [--wait] [--lines <n>]"
allowed-tools: Bash(node:*), Write
---

Raw arguments:

$ARGUMENTS

Steps (run each command in the foreground, not with `run_in_background`):

- Get a fresh input file path: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- Write the raw arguments above to that path exactly as given (it may be empty).
- Run it, with a Bash timeout of 600000 ms when `--wait` is given: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" status --input "<path>"`
- Show the output as a compact list or single-job summary.
