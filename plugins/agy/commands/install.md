---
description: Install the agy CLI (Google Antigravity) with the official installer, after asking
argument-hint: ""
allowed-tools: Bash(node:*), AskUserQuestion
---

- Run each command below in the foreground, not with `run_in_background`.
- First check without installing: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" install`
- If agy is already installed, say so and suggest `/agy:setup`.
- Otherwise use AskUserQuestion once: explain that this downloads and runs Google's official installer (the command printed above), and offer "Install agy" and "Not now".
- Only if the user agrees, run, with a Bash timeout of 600000 ms: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" install --yes`
- Afterwards tell the user to run `agy` once in a terminal to sign in, then `/agy:setup`.

Never run `install --yes` without the user's explicit consent.
