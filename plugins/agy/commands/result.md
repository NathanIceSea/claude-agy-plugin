---
description: Show the stored answer of an agy job (the newest finished one by default)
argument-hint: "[job-id]"
allowed-tools: Bash(node:*)
---

Raw arguments: $ARGUMENTS

Run:

`node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" result $ARGUMENTS`

A job id looks like `20261128-195112-a3f9`; pass nothing else. Show the output as it is, attributed to agy.
