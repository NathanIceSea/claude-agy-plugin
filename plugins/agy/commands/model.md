---
description: Show or set the default agy model (and effort) used when a command has no --model
argument-hint: "[slug | label | alias | default] [--effort <low|medium|high|xhigh|max>]"
allowed-tools: Bash(node:*), Write
---

Raw arguments:

$ARGUMENTS

Steps (run each command in the foreground, not with `run_in_background`):

- Get a fresh input file path: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- Write the raw arguments above to that path exactly as given (it may be empty). Quote labels containing spaces if needed (for example `"Gemini 4 Hydrogen (High)"`).
- Run it: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" model --input "<path>"`
- The setting is stored in the plugin's own config and applies immediately. Report the result.
