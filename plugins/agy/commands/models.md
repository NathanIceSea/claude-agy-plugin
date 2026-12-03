---
description: List the models this account can use with agy, with their aliases
argument-hint: "[--refresh]"
allowed-tools: Bash(node:*), Write
---

Raw arguments:

$ARGUMENTS

Steps (run each command in the foreground, not with `run_in_background`):

- Get a fresh input file path: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- Write the raw arguments above to that path exactly as given (it may be empty).
- Run it: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" models --input "<path>"`
- Show the list. Point out what runs without `--model` use (the first line: a default set with `/agy:model`, or agy's current model, the one selected in agy's own CLI), that `--model` accepts a slug, a label or an alias, and that `/agy:model <value>` changes the default.
