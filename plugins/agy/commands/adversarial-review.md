---
description: Have agy (Google Antigravity) challenge your change: design, assumptions, failure scenarios (read-only only)
argument-hint: "[--base <ref>] [--model <m>] [--effort <e>] [--resume [id]] [--background] [--allow-sensitive] [what to challenge]"
allowed-tools: Bash(node:*), Write
---

agy tries to break the local change: it questions the design and its assumptions and gives concrete failure scenarios. Same scope and read-only enforcement as `/agy:review`: uncommitted work by default, or the committed changes since `--base <ref>`. `--write` and `--auto` are rejected.

Raw arguments:

$ARGUMENTS

Steps:

- Get a fresh input file path: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- Write the raw arguments above to that path exactly as given (it may be empty).
- Run it, with a Bash timeout of 600000 ms: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" adversarial-review --input "<path>"`
- If `--background` was used, show the started job id and the `/agy:status` and `/agy:result` commands to retrieve the review later.
- Otherwise show the review to the user as it is, attributed to agy. Do not fix anything in this command.
