---
description: Get an independent plan from agy (Google Antigravity) for the current task, then compare it with yours
argument-hint: "[--write|--auto] [--model <m>] [--effort <e>] [--resume [id]] [--detach] [what to plan, if not obvious from the conversation]"
allowed-tools: Bash(node:*), Write, Read, Glob, Grep
---

Ask agy for an independent plan for the task at hand, to catch blind spots.

Raw arguments:

$ARGUMENTS

Write a problem brief. The value of a second plan comes from its independence, so the brief states the problem and never the answer:

- Goal: what the user wants to achieve and why.
- Context: the relevant parts of the system, with file paths agy should read.
- Constraints: hard requirements (with their reasons) and soft preferences (with the room they leave).
- Requirements and acceptance criteria: how a finished solution is judged.
- Open points the user has not decided.
- Leave out your own plan, your preferred approach, rejected options and anything that hints at a solution.
- Write the brief in the user's language; agy answers in the language of the brief.

Then:

- Get a fresh input file path: `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" new-input`
- Write to that path: the leading `--flags` from the raw arguments (if any) on the first line, a blank line, then the brief.
- Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/agy-companion.mjs" plan --input "<path>"`:
  - without `--detach`, as a Bash background task (`run_in_background`) with no timeout; Claude Code reports when it ends, then read its output;
  - with `--detach`, in the foreground: it returns a job id at once. Show the job id and stop here; compare the plans only after retrieving the finished result with `/agy:result <id>`.
- Otherwise show agy's plan to the user as it is, attributed to agy.
- If you have a plan of your own, compare the two after it: where they agree, where they differ and why, and what each one misses. Recommend, but leave the decision to the user.

Never add `--write`, `--auto` or `--allow-unprotected-git` yourself; only the user chooses them.
