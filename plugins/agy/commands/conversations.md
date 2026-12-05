---
description: List, inspect, clean or release the agy conversations tracked by this plugin
argument-hint: "[list [--session <id>|--workspace|--all] | show <id> | clean <id…|--session <id>|--workspace|--all> | release <id…>]"
allowed-tools: Bash(node:*), Write, AskUserQuestion
---

Manage the agy conversations created and tracked by this plugin. Handoff conversations from `/agy:transfer` and external conversations continued with `--resume <uuid>` are not tracked here.

Raw arguments:

$ARGUMENTS

Use a full UUID or a unique 6 to 8 digit hexadecimal short id for a managed conversation. The conversation ledger resolves short ids across all scopes.

Run these steps in the foreground.

- Get a fresh input file path: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- Write the raw arguments to the file. If the user entered the internal `delete` action, replace it with `clean` and keep the ids.
- Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" conversations --input "<path>"`.
- For listing, showing or releasing conversations, relay the result and finish. The rest applies to `clean`.
- Show the candidates and stop if there are none. Explain that deletion from agy's history cannot be undone. For any conversation marked "continued outside the plugin", mention `/agy:conversations release <id>` as a way to keep it.
- For up to four candidates, use one AskUserQuestion with `multiSelect` enabled. Ask the user to select the conversations to delete. Give each candidate an option labeled with its short id and command kind, and include the last activity time and its source, size, flags and request preview in the description. The answer returns labels, so every label must be unique: if two labels would match, lengthen those candidates' short ids until they differ. With one candidate, also add a "Cancel" option, because a question needs at least two options. An empty selection, "Cancel", or cancellation in Other ends the command.
- For more than four candidates, list them all in the message before asking a single-choice question with "Delete all (N conversations)" and "Cancel". Tell the user they can enter ids to keep in the built-in Other field. Resolve those ids only against the candidates and exclude the matching UUIDs. Ask again if any id is invalid or ambiguous. An empty deletion set ends the command.
- Only after confirmation, run `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" conversations delete <full-UUID…>` with the confirmed full UUIDs, then report deletions, skips and failures.
