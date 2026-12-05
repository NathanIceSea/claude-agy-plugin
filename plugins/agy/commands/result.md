---
description: Show the stored answer of an agy job (the newest finished one by default)
argument-hint: "[job-id]"
allowed-tools: Bash(node:*), Write
---

Raw arguments:

$ARGUMENTS

Steps (run each command in the foreground, not with `run_in_background`):

- Get a fresh input file path: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- Write the raw arguments above to that path exactly as given (it may be empty).
- Run it: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" result --input "<path>"`
- Show the output as it is, attributed to agy.
