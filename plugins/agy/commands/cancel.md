---
description: Cancel a running agy job (pass a job id, or --all to cancel every running job in this workspace)
argument-hint: "[job-id | --all]"
allowed-tools: Bash(node:*), Write
---

Raw arguments:

$ARGUMENTS

Steps (run each command in the foreground, not with `run_in_background`):

- Get a fresh input file path: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- Write the raw arguments above to that path exactly as given (it may be empty).
- Run it: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" cancel --input "<path>"`
- Report what was asked to stop or cancelled (with no arguments, this lists active jobs without cancelling them).
