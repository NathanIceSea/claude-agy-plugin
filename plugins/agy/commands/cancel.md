---
description: Cancel a running agy job (all running jobs in this workspace when no id is given)
argument-hint: "[job-id]"
allowed-tools: Bash(node:*)
---

Raw arguments: $ARGUMENTS

Run:

`node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" cancel $ARGUMENTS`

A job id looks like `20261128-195112-a3f9`; pass nothing else. Report what was cancelled.
