---
description: Show agy jobs in this workspace, or one job's progress (add --wait to wait for it)
argument-hint: "[job-id] [--wait]"
allowed-tools: Bash(node:*)
---

Raw arguments: $ARGUMENTS

Run, with a Bash timeout of 600000 ms when `--wait` is given:

`node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" status $ARGUMENTS`

A job id looks like `20261128-195112-a3f9`; pass nothing else. Show the output as a compact list.
