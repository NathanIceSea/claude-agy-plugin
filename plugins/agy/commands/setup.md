---
description: Check agy (Google Antigravity) for this plugin: install, version, sign-in, sandbox
argument-hint: "[--probe]"
allowed-tools: Bash(node:*), Write
---

Raw arguments:

$ARGUMENTS

Steps (run each command in the foreground, not with `run_in_background`):

- Get a fresh input file path: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- Write the raw arguments above to that path exactly as given (it may be empty).
- Run it, with a Bash timeout of 300000 ms: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" setup --input "<path>"`

`--probe` checks the terminal sandbox with one real agy run (it uses a little quota) and remembers the result.

Report the result and, for anything failing, the fix:

- agy not found → `/agy:install`, or set `CC_AGY_BIN`.
- version below the minimum → `/agy:update`.
- version FAILED or NOT RECOGNIZED → show agy's exit status and error, or relay the version output so the user can check it.
- model list FAILED → if agy is not signed in, run `agy` once in a terminal to sign in; otherwise report agy's error.
- model list NOT RECOGNIZED → agy's output changed in a way the plugin does not read; show what agy printed and suggest updating the plugin.
- sandbox not available → read and write runs work without terminal commands, and `--auto` is unavailable.
