---
description: Update the agy CLI (Google Antigravity) and refresh the model list
argument-hint: ""
allowed-tools: Bash(node:*)
---

Run in the foreground (not with `run_in_background`), with a Bash timeout of 600000 ms:

`node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" update`

Report the version check before and after the update, including failures or version output the plugin could not recognize. Summarize any recent changes printed by a successful changelog query.
