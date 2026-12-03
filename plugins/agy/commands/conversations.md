---
description: List, inspect, clean or release the agy conversations tracked by this plugin
argument-hint: "[list | show <id> | clean <id…|--session <id>|--workspace|--all> | release <id…>] [--session <id>|--workspace|--all]"
allowed-tools: Bash(node:*), Write, AskUserQuestion
---

Manage the agy conversations created and tracked by this plugin. Handoff conversations from `/agy:transfer` and external conversations continued with `--resume <uuid>` are not tracked here.

Raw arguments:

$ARGUMENTS

Steps (run each command in the foreground, not with `run_in_background`):

- Get a fresh input file path: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- Write the raw arguments above to that path exactly as given (it may be empty).
- Run it (`--preview` rejects `--confirm`, so `clean` can only preview here): `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" conversations --preview --input "<path>"`
- Show the output.
- If the action was `clean` and the output lists conversations with a `--confirm <token>` command:
  - Use AskUserQuestion to confirm: state how many conversations will be permanently deleted from agy's history (note any marked "continued outside the plugin", which can be released instead) and that deletion cannot be undone.
  - Only after the user confirms, run with that exact token: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" conversations clean --confirm <token>`
  - Never run `--confirm` without the user's explicit consent.
