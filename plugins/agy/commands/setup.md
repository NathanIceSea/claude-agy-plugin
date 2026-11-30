---
description: Check agy (Google Antigravity) for this plugin: install, version, sign-in, sandbox
argument-hint: "[--probe]"
allowed-tools: Bash(node:*), Write
---

Raw arguments:

$ARGUMENTS

Steps:

- Get a fresh input file path: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- Write the raw arguments above to that path exactly as given (it may be empty).
- Run it, with a Bash timeout of 300000 ms: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" setup --input "<path>"`

`--probe` checks the terminal sandbox with one real agy run (it uses a little quota) and remembers the result.

Report the result and, for anything failing, the fix:

- agy not found → `/agy:install`, or set `AGY_BIN`.
- version too old → `/agy:update`.
- sign-in failed → run `agy` once in a terminal to sign in.
- sandbox not available → read and write runs work without terminal commands, and `--auto` is unavailable.
