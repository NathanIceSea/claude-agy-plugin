---
description: List the models this account can use with agy, with their aliases
argument-hint: "[--refresh]"
allowed-tools: Bash(node:*)
---

Raw arguments: $ARGUMENTS

Run:

`node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" models $ARGUMENTS`

Show the list. Point out the default model, that `--model` accepts a slug, a label or an
alias, and that `/agy:model <value>` changes the default.
