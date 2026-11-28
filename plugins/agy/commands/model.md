---
description: Show or set the default agy model (and effort) used when a command has no --model
argument-hint: "[slug | label | alias | default] [--effort <low|medium|high|xhigh|max>]"
allowed-tools: Bash(node:*), Write
---

Raw arguments:

$ARGUMENTS

- With no arguments, run:
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" model`
- Otherwise pass the value as one argument (quote labels that contain spaces), for example:
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" model "Gemini 4 Hydrogen (High)"`
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" model hydrogen --effort high`
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" model default`

The setting is stored in the plugin's own config and applies immediately. Report the result.
